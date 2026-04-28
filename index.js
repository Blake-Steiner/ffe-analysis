const express = require('express');
const cors = require('cors');
const ee = require('@google/earthengine');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const axios = require('axios');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '');
const model = genAI.getGenerativeModel({ model: "gemini-3-flash-preview" });

const PORT = process.env.PORT || 8080;
const isProd = process.env.NODE_ENV === 'production';

async function setupServer() {
  if (!isProd) {
    const { createServer: createViteServer } = require('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    // Use vite's connect instance as middleware
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));

    // Explicitly add catch-all route for SPA when in production mode.
    // In dev mode, Vite handles SPA routing via appType 'spa' above.
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist/index.html'));
    });
  }

  app.listen(PORT, () => {
    console.log(`Unified server listening on port ${PORT}`);
  });
}
// We don't call setupServer() here immediately, because there are other API routes
// defined subsequently in this file! So we should move setupServer() call to the END of the file!

const { GoogleAuth } = require('google-auth-library');

// Initialize Earth Engine using Application Default Credentials
const initializeEE = async () => {
  try {
    const auth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/earthengine', 'https://www.googleapis.com/auth/cloud-platform']
    });

    const client = await auth.getClient();
    const headers = await client.getRequestHeaders();
    const token = headers.Authorization.split(' ')[1];

    ee.data.setAuthToken('', 'Bearer', token, 3600, [], () => {
      ee.initialize(null, null, () => {
        console.log('Earth Engine initialized successfully via ADC');
      }, (err) => {
        console.error('Earth Engine initialization failed:', err);
      });
    }, false);

  } catch (err) {
    console.error('Authentication failed:', err);
  }
};

initializeEE();

app.post('/api/elevation', (req, res) => {
  const { locations } = req.body; // Array of [lat, lon]

  if (!locations || !Array.isArray(locations)) {
    return res.status(400).json({ error: 'Invalid locations array' });
  }

  try {
    const points = ee.FeatureCollection(
      locations.map(([lat, lon]) => ee.Feature(ee.Geometry.Point([lon, lat])))
    );

    // Using USGS/3DEP/1m with 10m fallback for highest resolution
    const dem1m = ee.ImageCollection('USGS/3DEP/1m').mosaic();
    const dem10m = ee.Image('USGS/3DEP/10m');
    const dem = dem1m.unmask(dem10m);

    const elevationData = dem.reduceRegions({
      collection: points,
      reducer: ee.Reducer.first(),
      scale: 1
    });

    elevationData.getInfo((info, err) => {
      if (err) {
        console.error('GEE getInfo error:', err);
        return res.status(500).json({ error: 'Earth Engine info request failed' });
      }
      if (!info || !info.features) {
        console.error('GEE getInfo returned invalid info:', info);
        return res.status(500).json({ error: 'Earth Engine returned no features' });
      }
      const results = info.features.map(f => f.properties.first);
      res.json({ elevations: results });
    });
  } catch (error) {
    console.error('GEE Processing error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

/**
 * Snap points to nearest roads using Google Maps Roads API
 */
app.post('/api/snap-to-roads', async (req, res) => {
  const { points } = req.body;
  const mapsApiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;

  if (!mapsApiKey) {
    return res.status(500).json({ error: 'Missing Maps API key' });
  }
  if (!points || !Array.isArray(points) || points.length === 0) {
    return res.status(400).json({ error: 'Invalid or missing points array' });
  }

  try {
    // Note: The Snap to Roads API limits the path parameter to 100 points per request.
    const pathParams = points.slice(0, 100).map(p => `${p.lat},${p.lng}`).join('|');
    const url = `https://roads.googleapis.com/v1/snapToRoads?path=${pathParams}&interpolate=true&key=${mapsApiKey}`;

    const response = await axios.get(url);
    const snappedPoints = response.data.snappedPoints;

    if (snappedPoints) {
      const coords = snappedPoints.map(p => ({
        lat: p.location.latitude,
        lng: p.location.longitude
      }));
      res.json({ points: coords });
    } else {
      res.status(400).json({ error: 'No snapped points returned from Roads API' });
    }
  } catch (error) {
    console.error('Roads API error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to snap to roads' });
  }
});

/**
 * AI analyzing FFE from a Street View image.
 */
app.post('/api/analyze-ffe', async (req, res) => {
  const { imageUrl, groundElev, heading, pitch, lat, lng } = req.body;
  const mapsApiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;

  if (!mapsApiKey) {
    console.error('Backend GOOGLE_MAPS_API_KEY is missing');
    return res.status(500).json({ error: 'Server configuration error: missing Maps API key' });
  }

  // Reconstruct URL to ensure we use the backend's key (avoiding 403s from restricted frontend keys)
  const finalImageUrl = (lat && lng)
    ? `https://maps.googleapis.com/maps/api/streetview?size=600x300&location=${lat},${lng}&heading=${heading || 0}&pitch=${pitch || 0}&fov=90&key=${mapsApiKey}`
    : imageUrl; // Fallback to provided URL if coords aren't sent

  if (!finalImageUrl) {
    return res.status(400).json({ error: 'Missing imageUrl or coordinates' });
  }

  try {
    console.log(`Fetching image for analysis from: ${finalImageUrl.replace(mapsApiKey, 'API_KEY_HIDDEN')}`);
    const response = await axios.get(finalImageUrl, { responseType: 'arraybuffer' });
    const imageBuffer = Buffer.from(response.data);

    const prompt = `
      You are an expert in civil engineering and flood risk assessment. 
      Analyze this Street View image to estimate the First Floor Elevation (FFE) of the primary building in view.
      
      Knowing Data:
      - Ground Elevation at camera location: ${groundElev} meters
      - Photo Heading: ${heading} degrees
      - Photo Pitch: ${pitch} degrees
      
      Tasks:
      1. Identify the primary building facing the camera.
      2. Identify the base of the first floor (the lowest floor above ground level).
      3. Estimate the vertical distance (height) from the ground level to the base of the first floor.
         (Note: The camera is typically mounted 2.5m above the ground).
      4. Estimate the horizontal distance from the camera to the building.
      
      Return your findings in JSON format:
      {
        "estimatedOffset": float (vertical distance in meters from ground to first floor),
        "estimatedDistance": float (horizontal distance in meters),
        "confidence": float (0-1),
        "reasoning": "string"
      }
    `;

    const result = await model.generateContent([
      prompt,
      {
        inlineData: {
          data: imageBuffer.toString('base64'),
          mimeType: 'image/jpeg'
        }
      }
    ]);

    const text = result.response.text();
    const jsonMatch = text.match(/\{[\s\S]*\}/);

    // Extract token usage if available
    const tokenUsage = result.response.usageMetadata ? {
      promptTokens: result.response.usageMetadata.promptTokenCount,
      completionTokens: result.response.usageMetadata.candidatesTokenCount,
      totalTokens: result.response.usageMetadata.totalTokenCount
    } : null;

    if (jsonMatch) {
      const analysis = JSON.parse(jsonMatch[0]);
      const finalFFE = parseFloat(groundElev) + analysis.estimatedOffset;
      res.json({ ...analysis, ffe: finalFFE, tokenUsage });
    } else {
      console.error('Gemini failed to return valid JSON:', text);
      res.status(500).json({ error: 'Failed to parse Gemini response' });
    }

  } catch (error) {
    if (error.response) {
      console.error('Image Fetch Error (Status):', error.response.status);
      console.error('Image Fetch Error (Data):', error.response.data.toString());
      res.status(500).json({
        error: `Failed to fetch image: API returned ${error.response.status}. Ensure your API key has NO referer restrictions for server-side use.`,
        details: error.response.data.toString()
      });
    } else {
      console.error('Gemini Analysis error:', error.message);
      res.status(500).json({ error: 'Internal Server Error during analysis' });
    }
  }
});

app.get('/api/config', (req, res) => {
  res.json({
    googleMapsApiKey: process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || ''
  });
});

app.get('/health', (req, res) => {
  res.send('OK');
});

// Call setupServer at the end of the file after all API routes are bound.
setupServer();

import React, { useState, useEffect, useRef } from 'react';
import { Map, Layers, Ruler, Camera, BarChart3, Info } from 'lucide-react';
import axios from 'axios';
import { TerraDraw, TerraDrawLineStringMode } from 'terra-draw';
import { TerraDrawGoogleMapsAdapter } from 'terra-draw-google-maps-adapter';

const GOOGLE_MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || '';

const fetchWithBackoff = async (url, data, maxRetries = 3) => {
    let delay = 1000;
    for (let i = 0; i < maxRetries; i++) {
        try {
            return await axios.post(url, data);
        } catch (err) {
            if (i === maxRetries - 1 || (err.response?.status !== 429 && err.response?.status !== 503)) {
                throw err;
            }
            console.warn(`Retry logic: hit ${err.response?.status || 'network error'}, retrying in ${delay}ms...`);
            await new Promise(res => setTimeout(res, delay));
            delay *= 2;
        }
    }
};

const App = () => {
    const mapRef = useRef(null);
    const searchInputRef = useRef(null);
    const coverageLayerRef = useRef(null);
    const processingMarkersRef = useRef([]);
    const highlightMarkerRef = useRef(null);
    const legendRef = useRef(null);
    const fovMarkerRef = useRef(null);
    const modalPanoRef = useRef(null);
    const terraDrawRef = useRef(null);
    const chartRef = useRef(null);
    const [map, setMap] = useState(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const activeRoadRef = useRef(null);
    const [sampledPoints, setSampledPoints] = useState([]);
    const [groundElevations, setGroundElevations] = useState([]);
    const [results, setResults] = useState(null);
    const [loading, setLoading] = useState(false);
    const [ffeOffset, setFfeOffset] = useState(""); // Default empty, wait for input/AI
    const [selectedPointIndex, setSelectedPointIndex] = useState(0);
    const [showCoverage, setShowCoverage] = useState(false);
    const [showModal, setShowModal] = useState(false);

    const [mapsApiKey, setMapsApiKey] = useState(null);

    useEffect(() => {
        const fetchConfig = async () => {
            try {
                const resp = await axios.get(`${BACKEND_URL}/api/config`);
                setMapsApiKey(resp.data.googleMapsApiKey);
            } catch (err) {
                console.error("Failed to fetch config:", err);
                setMapsApiKey(GOOGLE_MAPS_KEY); // Fallback to build-time key
            }
        };
        fetchConfig();
    }, []);

    useEffect(() => {
        if (!mapsApiKey) return;

        // Custom implementation of the Google Maps loader snippet
        const loadMaps = () => {
            const google = window.google || (window.google = {});
            const maps = google.maps || (google.maps = {});

            if (maps.importLibrary) {
                initMap();
                loadGoogleCharts();
                return;
            }

            const libraries = new Set();
            const urlParams = new URLSearchParams();
            urlParams.set("key", mapsApiKey);
            urlParams.set("v", "weekly");
            urlParams.set("loading", "async");

            // Scoping 'h' outside the injection function as per official spec
            let h;
            const u = () => h || (h = new Promise(async (f, n) => {
                const a = document.createElement("script");
                urlParams.set("libraries", [...libraries].join(","));
                urlParams.set("callback", "google.maps.__ib__");
                a.src = `https://maps.googleapis.com/maps/api/js?` + urlParams;
                maps.__ib__ = f;
                a.onerror = () => h = n(Error("Google Maps could not load."));
                document.head.append(a);
            }));

            maps.importLibrary = (f, ...n) => {
                libraries.add(f);
                return u().then(() => maps.importLibrary(f, ...n));
            };

            initMap();
            loadGoogleCharts();
        };

        loadMaps();
    }, [mapsApiKey]);

    const loadGoogleCharts = () => {
        const script = document.createElement('script');
        script.src = 'https://www.gstatic.com/charts/loader.js';
        script.onload = () => {
            window.google.charts.load('current', { packages: ['corechart'] });
        };
        document.head.appendChild(script);
    };

    const initMap = async () => {
        // Prevent double initialization forming broken map states and detached listeners
        if (mapRef.current && mapRef.current.hasChildNodes()) return;

        try {
            const google = window.google;

            // Standard library imports
            const [{ Map }, { StreetViewCoverageLayer }] = await Promise.all([
                google.maps.importLibrary("maps"),
                google.maps.importLibrary("streetView"),
                google.maps.importLibrary("geometry")
            ]);

            const { ControlPosition, SymbolPath, event } = await google.maps.importLibrary("core");

            const mapInstance = new Map(mapRef.current, {
                center: { lat: 36.8853, lng: -76.3059 },
                zoom: 16,
                mapId: 'f5f6e8e7e6e5e4e3',
                mapTypeControl: false,
                streetViewControl: false,
                fullscreenControl: false,
            });
            window.google.maps.SymbolPath = SymbolPath; // Global convenience

            const { PlaceAutocompleteElement } = await google.maps.importLibrary("places");
            const autocompleteWidget = new PlaceAutocompleteElement();
            if (searchInputRef.current) {
                searchInputRef.current.innerHTML = '';
                searchInputRef.current.appendChild(autocompleteWidget);
            }

            autocompleteWidget.addEventListener("gmp-select", async (e) => {
                try {
                    // Modern Maps API uses gmp-select and serves placePrediction
                    const prediction = e.placePrediction || (e.detail && e.detail.placePrediction);
                    if (!prediction) return;

                    const place = prediction.toPlace();
                    await place.fetchFields({ fields: ['viewport', 'location'] });

                    if (!place.location) return;

                    // In Maps SDK v3, the new place object's viewport sometimes fails to trigger fitBounds
                    // We reliably zoom using the exact point location instead
                    mapInstance.setCenter(place.location);
                    mapInstance.setZoom(17);

                    console.log("Zoomed map to:", place.location.toString());
                } catch (err) {
                    console.error("Autocomplete select error:", err);
                    alert("Autocomplete error: " + err.message);
                }
            });

            coverageLayerRef.current = new StreetViewCoverageLayer();
            setMap(mapInstance);
        } catch (error) {
            console.error("Initialization error:", error);
        }
    };

    useEffect(() => {
        if (!map || terraDrawRef.current) return;

        try {
            console.log("Initializing TerraDraw with map:", map);
            const td = new TerraDraw({
                adapter: new TerraDrawGoogleMapsAdapter({
                    map,
                    lib: window.google.maps
                }),
                modes: [new TerraDrawLineStringMode({
                    styles: {
                        lineColor: '#ff4757',
                        lineWeight: 6,
                        pointColor: '#ff4757',
                        pointOutlineColor: '#ffffff',
                        pointOutlineWeight: 2,
                    }
                })]
            });
            td.start();
            terraDrawRef.current = td;
            console.log("TerraDraw started successfully");
        } catch (err) {
            console.error("TerraDraw startup error:", err);
        }
    }, [map]);

    // Custom Drawing Implementation (TerraDraw)
    const startDrawing = () => {
        if (!terraDrawRef.current) return;

        // Reset Interface State
        setIsDrawing(true);
        setResults(null);
        setSampledPoints([]);
        setGroundElevations([]);
        setFfeOffset("");
        setSelectedPointIndex(0);

        if (chartRef.current) {
            chartRef.current.clearChart();
            chartRef.current = null;
        }

        // Clear Active Objects
        if (activeRoadRef.current) {
            activeRoadRef.current.setMap(null);
            activeRoadRef.current = null;
        }
        processingMarkersRef.current.forEach(m => m.setMap(null));
        processingMarkersRef.current = [];
        if (highlightMarkerRef.current) {
            highlightMarkerRef.current.setMap(null);
            highlightMarkerRef.current = null;
        }
        if (fovMarkerRef.current) {
            fovMarkerRef.current.setMap(null);
            fovMarkerRef.current = null;
        }

        terraDrawRef.current.clear(); // Ensure drawn lines map is completely empty
        terraDrawRef.current.setMode('linestring');
    };

    const cancelDrawing = () => {
        if (!terraDrawRef.current) return;
        setIsDrawing(false);
        terraDrawRef.current.setMode('static');
    };

    useEffect(() => {
        if (!terraDrawRef.current) return;

        const handleFinish = async () => {
            const snapshot = terraDrawRef.current.getSnapshot();
            const lastFeature = snapshot[snapshot.length - 1];
            if (!lastFeature || lastFeature.geometry.type !== 'LineString') return;

            setIsDrawing(false);
            terraDrawRef.current.setMode('static');

            const coords = lastFeature.geometry.coordinates.map(c => ({ lat: c[1], lng: c[0] }));

            try {
                setLoading('Snapping to roads...');
                const snapResp = await axios.post(`${BACKEND_URL}/api/snap-to-roads`, { points: coords });
                const snappedPath = snapResp.data.points;

                // Clean up the drawn line from TerraDraw ONLY after successfully retrieving snapped coords
                terraDrawRef.current.clear();

                const { Polyline: MapPolyline } = await google.maps.importLibrary("maps");
                const { LatLngBounds: MapBounds } = await google.maps.importLibrary("core");

                activeRoadRef.current = new MapPolyline({
                    path: snappedPath,
                    strokeColor: "#4285F4",
                    strokeOpacity: 0.8,
                    strokeWeight: 8,
                    editable: false,
                    map: map
                });

                const snappedBounds = new MapBounds();
                snappedPath.forEach(p => snappedBounds.extend(p));
                map.fitBounds(snappedBounds);

                const sampled = processRoad(activeRoadRef.current);
                setSampledPoints(sampled);
                setSelectedPointIndex(0);
                fetchElevations(sampled);
            } catch (err) {
                console.error("Road snapping failed:", err);
                // We explicitly do NOT fall back to un-snapped coordinates per user request
                // Clean up the rejected drawn line and alert the user
                terraDrawRef.current.clear();
                alert("Failed to snap the drawn route to nearest roads. Please try drawing a clearer route.");
            } finally {
                setLoading(false);
            }
        };

        terraDrawRef.current.on('finish', handleFinish);
        return () => {
            if (terraDrawRef.current) terraDrawRef.current.off('finish', handleFinish);
        };
    }, [map]);

    const fetchElevations = async (points) => {
        if (!points || points.length === 0) return;
        try {
            const resp = await axios.post(`${BACKEND_URL}/api/elevation`, {
                locations: points.map(p => [p.lat, p.lng])
            });
            const elevations = resp.data.elevations;
            setGroundElevations(elevations);

            // Initialize processing markers (Grey/Waiting)
            const [{ Marker }, { SymbolPath }] = await Promise.all([
                google.maps.importLibrary("marker"),
                google.maps.importLibrary("core")
            ]);
            processingMarkersRef.current.forEach(m => m.setMap(null));
            processingMarkersRef.current = points.map((p, i) => new Marker({
                position: { lat: p.lat, lng: p.lng },
                map: map,
                icon: {
                    path: SymbolPath.CIRCLE,
                    scale: 5,
                    fillColor: '#94a3b8',
                    fillOpacity: 0.8,
                    strokeWeight: 1,
                    strokeColor: '#f8fafc'
                },
                title: `Point ${i + 1}: Waiting`,
                zIndex: 1100
            }));
        } catch (err) {
            console.error("Eager elevation fetch failed:", err);
        }
    };

    useEffect(() => {
        if (map && coverageLayerRef.current) {
            coverageLayerRef.current.setMap(showCoverage ? map : null);
        }
    }, [showCoverage, map]);

    useEffect(() => {
        if (!map || sampledPoints.length === 0) return;

        const point = sampledPoints[selectedPointIndex];
        const google = window.google;

        // Ensure FOV Marker exists (the blue cone)
        if (!fovMarkerRef.current) {
            fovMarkerRef.current = new google.maps.Marker({
                map: map,
                icon: {
                    path: "M 0,0 L -10,-20 A 25,25 0 0 1 10,-20 Z", // 90deg cone
                    fillColor: "#3b82f6",
                    fillOpacity: 0.4,
                    strokeColor: "#3b82f6",
                    strokeWeight: 1,
                    scale: 2,
                    anchor: new google.maps.Point(0, 0),
                    rotation: point.heading
                },
                zIndex: 999
            });
        }

        // Ensure Pegman Marker exists
        if (!highlightMarkerRef.current) {
            highlightMarkerRef.current = new google.maps.Marker({
                map: map,
                icon: {
                    url: '/pegman.png',
                    scaledSize: new google.maps.Size(32, 48), // Adjusted for typical sprite ratio
                    anchor: new google.maps.Point(16, 48)
                },
                zIndex: 1000
            });
        }

        const pos = { lat: point.lat, lng: point.lng };
        highlightMarkerRef.current.setPosition(pos);
        fovMarkerRef.current.setPosition(pos);
        fovMarkerRef.current.setIcon({
            ...fovMarkerRef.current.getIcon(),
            rotation: point.heading
        });
    }, [selectedPointIndex, sampledPoints, map]);

    useEffect(() => {
        if ((results || groundElevations.length > 0) && window.google && window.google.charts) {
            window.google.charts.setOnLoadCallback(drawChart);

            // Make chart responsive
            const handleResize = () => drawChart();
            window.addEventListener('resize', handleResize);
            return () => window.removeEventListener('resize', handleResize);
        }
    }, [results, groundElevations, ffeOffset]);

    const drawChart = () => {
        const google = window.google;
        const data = new google.visualization.DataTable();
        data.addColumn('number', 'Distance');
        data.addColumn('number', 'Ground Elevation');
        data.addColumn('number', 'Manual FFE');
        data.addColumn('number', 'Gemini AI FFE');

        const sourceElevations = results ? results.elevations : groundElevations;
        if (!sourceElevations || sourceElevations.length === 0) return;

        const offsetVal = parseFloat(ffeOffset);
        const hasOffset = !isNaN(offsetVal);

        const chartData = sourceElevations.map((elev, i) => [
            i * 50,
            parseFloat(elev),
            hasOffset ? parseFloat(elev) + offsetVal : null,
            results?.geminiElevations[i]?.ffe || null
        ]);

        data.addRows(chartData);

        const options = {
            title: results ? 'Elevation Profile: Ground vs FFE' : 'Terrain Profile (Ground)',
            curveType: 'function',
            legend: {
                position: 'bottom',
                textStyle: { color: '#cbd5e1' }
            },
            backgroundColor: 'transparent',
            colors: ['#64748b', '#2563eb', '#10b981'], // Grey for ground, Blue for manual, Green for AI
            hAxis: {
                title: 'Distance (m)',
                titleTextStyle: { color: '#94a3b8' },
                textStyle: { color: '#94a3b8' },
                gridlines: { color: '#334155' }
            },
            vAxis: {
                title: 'Elevation (m)',
                titleTextStyle: { color: '#94a3b8' },
                textStyle: { color: '#94a3b8' },
                gridlines: { color: '#334155' }
            },
            chartArea: { width: '85%', height: '70%' },
            titleTextStyle: { color: '#f8fafc' },
            animation: {
                startup: true,
                duration: 600,
                easing: 'out'
            },
            series: {
                0: { lineWidth: 1, areaOpacity: 0.1, type: 'area' }, // Ground as area
                1: { lineWidth: 2, lineDashStyle: [4, 4] },
                2: { lineWidth: 3 }
            }
        };

        if (!chartRef.current) {
            chartRef.current = new google.visualization.LineChart(document.getElementById('ffe_chart'));

            // Sync hover with map/StreetView
            google.visualization.events.addListener(chartRef.current, 'onmouseover', (e) => {
                if (e.row !== null) {
                    setSelectedPointIndex(e.row);
                }
            });
        }

        chartRef.current.draw(data, options);
    };

    const processRoad = (polyline) => {
        const google = window.google;
        const path = polyline.getPath();
        const interval = 50; // Sample every 50 meters
        const points = [];

        // Add first point(s)
        const startPoint = path.getAt(0);
        const startHeading = google.maps.geometry.spherical.computeHeading(path.getAt(0), path.getAt(1));
        points.push(
            { lat: startPoint.lat(), lng: startPoint.lng(), heading: (startHeading + 90) % 360, side: 'right' },
            { lat: startPoint.lat(), lng: startPoint.lng(), heading: (startHeading - 90 + 360) % 360, side: 'left' }
        );

        let distanceTraveled = 0;
        let nextSampleDistance = interval;

        for (let i = 0; i < path.getLength() - 1; i++) {
            const p1 = path.getAt(i);
            const p2 = path.getAt(i + 1);
            const segmentLength = google.maps.geometry.spherical.computeLength([p1, p2]);
            const segmentHeading = google.maps.geometry.spherical.computeHeading(p1, p2);

            while (nextSampleDistance <= distanceTraveled + segmentLength) {
                const distanceInSegment = nextSampleDistance - distanceTraveled;
                const point = google.maps.geometry.spherical.computeOffset(p1, distanceInSegment, segmentHeading);

                points.push(
                    { lat: point.lat(), lng: point.lng(), heading: (segmentHeading + 90) % 360, side: 'right' },
                    { lat: point.lat(), lng: point.lng(), heading: (segmentHeading - 90 + 360) % 360, side: 'left' }
                );
                nextSampleDistance += interval;
            }
            distanceTraveled += segmentLength;
        }

        return points;
    };

    const fitBoundsToPath = () => {
        if (!map || !activeRoadRef.current) return;
        const google = window.google;
        const bounds = new google.maps.LatLngBounds();
        activeRoadRef.current.getPath().forEach(point => bounds.extend(point));
        map.fitBounds(bounds);
    };

    useEffect(() => {
        if (!map || !mapRef.current) return;

        const observer = new ResizeObserver(() => {
            window.google.maps.event.trigger(map, 'resize');
            if (activeRoadRef.current) {
                fitBoundsToPath();
            }
        });

        observer.observe(mapRef.current);
        return () => observer.disconnect();
    }, [map]);

    const calculateFFE = async () => {
        if (groundElevations.length === 0) {
            alert("Waiting for ground elevation data...");
            return;
        }

        setLoading(true);
        const { SymbolPath } = await google.maps.importLibrary("core");
        try {
            const elevations = groundElevations;
            const meanGround = elevations.reduce((sum, elev) => sum + parseFloat(elev), 0) / elevations.length;
            const meanFFE = meanGround + parseFloat(ffeOffset || 0);

            // Pre-seed results state for dynamic charting
            setResults({
                meanGround: meanGround.toFixed(2),
                meanFFE: meanFFE.toFixed(2),
                meanGeminiFFE: 'N/A',
                count: elevations.length,
                elevations: elevations,
                geminiElevations: new Array(sampledPoints.length).fill(null),
                totalTokens: 0
            });

            const geminiResults = [];
            const batchSize = 10; // High parallelism

            for (let i = 0; i < sampledPoints.length; i += batchSize) {
                const batch = sampledPoints.slice(i, i + batchSize);

                // Set batch to Processing (Pulsing Blue)
                batch.forEach((_, idx) => {
                    const marker = processingMarkersRef.current[i + idx];
                    if (marker) {
                        marker.setIcon({
                            path: google.maps.SymbolPath.CIRCLE,
                            scale: 8,
                            fillColor: '#3b82f6',
                            fillOpacity: 0.6,
                            strokeWeight: 2,
                            strokeColor: '#f8fafc'
                        });
                        marker.setTitle(`Point ${i + idx + 1}: Processing...`);
                    }
                });

                const batchPromises = batch.map(async (point, index) => {
                    const globalIndex = i + index;
                    const imageUrl = getStreetViewUrl(point);
                    if (!imageUrl) return { ffe: null, reasoning: 'URL Generation Failed' };

                    let pointResult;
                    try {
                        const analysisResp = await axios.post(`${BACKEND_URL}/api/analyze-ffe`, {
                            imageUrl,
                            groundElev: elevations[globalIndex],
                            heading: point.heading,
                            lat: point.lat,
                            lng: point.lng
                        });

                        // Set point to Complete (Green)
                        const marker = processingMarkersRef.current[globalIndex];
                        if (marker) {
                            marker.setIcon({
                                path: google.maps.SymbolPath.CIRCLE,
                                scale: 6,
                                fillColor: '#10b981',
                                fillOpacity: 0.9,
                                strokeWeight: 1,
                                strokeColor: '#f8fafc'
                            });
                            marker.setTitle(`Point ${globalIndex + 1}: Complete`);
                        }

                        pointResult = analysisResp.data;
                    } catch (err) {
                        console.error(`AI analysis failed for point ${globalIndex}:`, err);
                        pointResult = { ffe: null, reasoning: 'Analysis failed' };
                    }

                    // Dynamically update the results state
                    setResults(prev => {
                        if (!prev) return prev;
                        const newGemini = [...prev.geminiElevations];
                        newGemini[globalIndex] = pointResult;

                        const validGemini = newGemini.filter(r => r && typeof r.ffe === 'number');
                        const tempMean = validGemini.length > 0
                            ? validGemini.reduce((a, b) => a + b.ffe, 0) / validGemini.length
                            : null;
                        const tokens = validGemini.reduce((sum, r) => sum + (r.tokenUsage?.totalTokens || 0), 0);

                        return {
                            ...prev,
                            geminiElevations: newGemini,
                            meanGeminiFFE: tempMean !== null ? tempMean.toFixed(2) : 'N/A',
                            totalTokens: tokens
                        };
                    });

                    return pointResult;
                });

                const results = await Promise.all(batchPromises);
                geminiResults.push(...results);
            }

            const validGemini = geminiResults.filter(r => r && typeof r.ffe === 'number');
            const meanGeminiFFE = validGemini.length > 0
                ? validGemini.reduce((a, b) => a + b.ffe, 0) / validGemini.length
                : null;

            // Pre-populate manual FFE offset based on AI results
            if (meanGeminiFFE !== null) {
                const calculatedOffset = meanGeminiFFE - meanGround;
                setFfeOffset(calculatedOffset.toFixed(2));
            }

        } catch (err) {
            console.error(err);
            alert('Error fetching elevation data. Verify backend endpoint.');
        } finally {
            setLoading(false);
        }
    };

    const openModal = () => {
        setShowModal(true);
    };

    useEffect(() => {
        if (showModal && window.google && sampledPoints[selectedPointIndex]) {
            const point = sampledPoints[selectedPointIndex];
            const panorama = new window.google.maps.StreetViewPanorama(
                document.getElementById('modal_pano'),
                {
                    position: { lat: point.lat, lng: point.lng },
                    pov: { heading: point.heading, pitch: 0 },
                    zoom: 1
                }
            );
        }
    }, [showModal, selectedPointIndex, sampledPoints]);

    const getStreetViewUrl = (point) => {
        if (!point || !mapsApiKey) return '';
        return `https://maps.googleapis.com/maps/api/streetview?size=600x300&location=${point.lat},${point.lng}&heading=${point.heading}&pitch=0&fov=90&key=${mapsApiKey}`;
    };

    return (
        <div className="dashboard">
            <div className="sidebar">
                <div>
                    <h1>FFE Analyzer</h1>
                    <p>Determine mean First Floor Elevation.</p>
                </div>

                <div className="card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                        <Layers size={16} />
                        <strong>Map Layers</strong>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                        <input
                            type="checkbox"
                            checked={showCoverage}
                            onChange={(e) => setShowCoverage(e.target.checked)}
                        />
                        <span style={{ fontSize: '0.875rem' }}>Show Street View Coverage</span>
                    </label>
                </div>

                <div className="card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.8rem' }}>
                        <Ruler size={16} />
                        <strong style={{ flex: 1 }}>Road Analysis</strong>
                        {isDrawing && (
                            <span style={{ fontSize: '0.65rem', background: '#ef4444', padding: '0.1rem 0.4rem', borderRadius: '1rem', color: 'white', fontWeight: 600 }}>DRAWING</span>
                        )}
                    </div>

                    {!isDrawing ? (
                        <button className="btn btn-primary" style={{ width: '100%', marginBottom: '0.5rem' }} onClick={startDrawing}>
                            <Ruler size={14} style={{ marginRight: '0.5rem' }} />
                            Draw Road Segment
                        </button>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.5rem' }}>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                                Click on map to add points.<br />Double-click to finish.
                            </div>
                            <button className="btn" style={{ width: '100%', background: '#ef4444' }} onClick={cancelDrawing}>
                                Cancel Drawing
                            </button>
                        </div>
                    )}

                    {sampledPoints.length > 0 && !isDrawing ? (
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{sampledPoints.length} points sampled.</p>
                    ) : !isDrawing && (
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Draw a road segment to begin.</p>
                    )}
                </div>

                {sampledPoints.length > 0 && (
                    <>
                        <div className="card">
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                                <Camera size={16} />
                                <strong>Street View Context</strong>
                            </div>
                            <div style={{ position: 'relative' }}>
                                <img
                                    src={getStreetViewUrl(sampledPoints[selectedPointIndex])}
                                    style={{ width: '100%', borderRadius: '0.5rem', marginBottom: '0.5rem' }}
                                    alt="Street View"
                                />
                                {results && results.geminiElevations[selectedPointIndex] && (
                                    <div style={{ fontSize: '0.75rem', padding: '0.5rem', background: 'rgba(16, 185, 129, 0.1)', borderRadius: '0.4rem', marginBottom: '0.5rem' }}>
                                        <div style={{ color: '#10b981', fontWeight: 600 }}>Gemini AI Est: {results.geminiElevations[selectedPointIndex].ffe?.toFixed(2)}m</div>
                                        {results.geminiElevations[selectedPointIndex].tokenUsage && (
                                            <div style={{ color: '#10b981', opacity: 0.8, fontSize: '0.7rem' }}>
                                                Tokens: {results.geminiElevations[selectedPointIndex].tokenUsage.totalTokens} (P: {results.geminiElevations[selectedPointIndex].tokenUsage.promptTokens} / C: {results.geminiElevations[selectedPointIndex].tokenUsage.completionTokens})
                                            </div>
                                        )}
                                        <div style={{ fontStyle: 'italic', marginTop: '0.2rem' }}>"{results.geminiElevations[selectedPointIndex].reasoning}"</div>
                                    </div>
                                )}
                                <button
                                    className="btn-overlay"
                                    onClick={openModal}
                                    title="Expand Street View"
                                >
                                    <Camera size={14} />
                                    Expand
                                </button>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1rem' }}>
                                <button className="btn" style={{ padding: '0.25rem 0.5rem' }} onClick={() => setSelectedPointIndex(Math.max(0, selectedPointIndex - 1))}>Back</button>
                                <span>Point {selectedPointIndex + 1}/{sampledPoints.length}</span>
                                <button className="btn" style={{ padding: '0.25rem 0.5rem' }} onClick={() => setSelectedPointIndex(Math.min(sampledPoints.length - 1, selectedPointIndex + 1))}>Next</button>
                            </div>

                            <div style={{ background: 'rgba(255, 255, 255, 0.05)', borderRadius: '0.5rem', padding: '0.75rem', marginBottom: '1rem' }}>
                                <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>Point Details</div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', fontSize: '0.7rem' }}>
                                    <div>Lat: <span style={{ color: '#f8fafc' }}>{sampledPoints[selectedPointIndex].lat.toFixed(5)}</span></div>
                                    <div>Lng: <span style={{ color: '#f8fafc' }}>{sampledPoints[selectedPointIndex].lng.toFixed(5)}</span></div>
                                    <div>Heading: <span style={{ color: '#f8fafc' }}>{sampledPoints[selectedPointIndex].heading.toFixed(1)}°</span></div>
                                    <div>Pitch: <span style={{ color: '#f8fafc' }}>0°</span></div>
                                    <div>FOV: <span style={{ color: '#f8fafc' }}>90°</span></div>
                                    {groundElevations.length > 0 && (
                                        <div>Elev: <span style={{ color: '#f8fafc' }}>{groundElevations[selectedPointIndex]?.toFixed(2)}m (USGS)</span></div>
                                    )}
                                </div>
                            </div>

                            {results && (
                                <>
                                    <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Estimated First Floor Height above ground (m)</label>
                                    <input
                                        type="number"
                                        className="input"
                                        step="0.1"
                                        value={ffeOffset}
                                        onChange={(e) => setFfeOffset(e.target.value)}
                                    />
                                </>
                            )}
                        </div>

                        <button className="btn" style={{ width: '100%' }} onClick={calculateFFE} disabled={loading}>
                            {loading ? 'Processing...' : results ? 'Re-calculate FFE' : 'Calculate mean FFE'}
                        </button>
                    </>
                )}

                {results && (
                    <div className="card" style={{ background: 'rgba(34, 197, 94, 0.1)', borderColor: '#22c55e' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                            <BarChart3 size={16} color="#22c55e" />
                            <strong>Results</strong>
                        </div>
                        <p>Mean Ground Elev: <strong>{results.meanGround}m</strong></p>
                        <p>Mean Manual FFE: <strong>{results.meanFFE}m</strong></p>
                        <p>Mean Gemini AI FFE: <strong style={{ color: '#fff', fontSize: '1.25rem' }}>{results.meanGeminiFFE}m</strong></p>
                        {results.totalTokens !== undefined && (
                            <p style={{ fontSize: '0.8rem', marginTop: '0.5rem', opacity: 0.8 }}>
                                Total Tokens Consumed: <strong>{results.totalTokens.toLocaleString()}</strong>
                            </p>
                        )}
                    </div>
                )}

                <div style={{ marginTop: 'auto' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <Info size={14} />
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Powered by Google Earth Engine</span>
                    </div>
                </div>
            </div>

            <div className="main-content">
                <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    <div className="search-container" ref={searchInputRef}>
                        {/* New PlaceAutocompleteElement will be appended here */}
                    </div>

                    <div className="map-container" ref={mapRef}></div>

                    <div className="map-legend" ref={legendRef} style={{ display: sampledPoints.length > 0 ? 'block' : 'none' }}>
                        <div style={{ fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.8rem', color: '#f8fafc' }}>Analysis Legend</div>
                        <div className="legend-item"><span className="dot" style={{ background: '#94a3b8' }}></span> Waiting</div>
                        <div className="legend-item"><span className="dot pulse" style={{ background: '#3b82f6' }}></span> Processing</div>
                        <div className="legend-item"><span className="dot" style={{ background: '#10b981' }}></span> Complete</div>
                        <div className="legend-item" style={{ paddingTop: '0.4rem', marginTop: '0.4rem', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                            <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#3b82f6', border: '1px solid white', display: 'inline-block' }}></span> Camera
                        </div>
                    </div>
                </div>
                {(results || groundElevations.length > 0) && (
                    <div className="chart-container">
                        <div id="ffe_chart" style={{ width: '100%', height: '300px' }}></div>
                    </div>
                )}
            </div>

            {showModal && (
                <div className="modal-overlay" onClick={() => setShowModal(false)}>
                    <div className="modal-content" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-layout">
                            <div id="modal_pano" className="modal-pano-container"></div>

                            <div className="modal-sidebar">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1.5rem' }}>
                                    <BarChart3 size={20} color="#10b981" />
                                    <h2 style={{ fontSize: '1.25rem', fontWeight: 700 }}>Analysis Panel</h2>
                                </div>

                                <div className="modal-section">
                                    <div className="modal-label">Gemini AI Estimation</div>
                                    {results && results.geminiElevations[selectedPointIndex] ? (
                                        <div className="modal-ai-card">
                                            <div className="ai-stat">
                                                <span className="ai-stat-label">Estimated FFE</span>
                                                <span className="ai-stat-value">{results.geminiElevations[selectedPointIndex].ffe?.toFixed(2)}m</span>
                                            </div>
                                            <div className="ai-stat">
                                                <span className="ai-stat-label">Confidence</span>
                                                <span className="ai-stat-value">{(results.geminiElevations[selectedPointIndex].confidence * 100).toFixed(0)}%</span>
                                            </div>
                                            <div className="ai-reasoning">
                                                "{results.geminiElevations[selectedPointIndex].reasoning}"
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="modal-info-text">Run analysis to see AI insights.</div>
                                    )}
                                </div>

                                <div className="modal-section">
                                    <div className="modal-label">Point Metadata</div>
                                    <div className="modal-control-card" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.8rem' }}>
                                        <div><span style={{ color: 'var(--text-muted)' }}>Lat:</span> {sampledPoints[selectedPointIndex].lat.toFixed(6)}</div>
                                        <div><span style={{ color: 'var(--text-muted)' }}>Lng:</span> {sampledPoints[selectedPointIndex].lng.toFixed(6)}</div>
                                        <div><span style={{ color: 'var(--text-muted)' }}>Heading:</span> {sampledPoints[selectedPointIndex].heading.toFixed(1)}°</div>
                                        <div><span style={{ color: 'var(--text-muted)' }}>Pitch:</span> 0°</div>
                                        <div><span style={{ color: 'var(--text-muted)' }}>FOV:</span> 90°</div>
                                        <div><span style={{ color: 'var(--text-muted)' }}>Source:</span> USGS 3DEP</div>
                                    </div>
                                </div>

                                {results && (
                                    <div className="modal-section">
                                        <div className="modal-label">Manual Calibration</div>
                                        <div className="modal-control-card">
                                            <div style={{ fontSize: '0.875rem', marginBottom: '0.8rem' }}>
                                                Adjust the estimated first floor height above ground (m)
                                            </div>
                                            <input
                                                type="number"
                                                className="input"
                                                step="0.1"
                                                value={ffeOffset}
                                                onChange={(e) => setFfeOffset(e.target.value)}
                                                style={{ fontSize: '1.1rem', padding: '0.8rem' }}
                                            />
                                            <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--border)' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                                                    <span>Ground Elevation:</span>
                                                    <span>{groundElevations[selectedPointIndex]?.toFixed(2)}m</span>
                                                </div>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, marginTop: '0.4rem' }}>
                                                    <span>Calculated FFE:</span>
                                                    <span>{ffeOffset !== "" ? (parseFloat(groundElevations[selectedPointIndex] || 0) + parseFloat(ffeOffset)).toFixed(2) : '---'}m</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <div style={{ marginTop: 'auto', display: 'flex', gap: '1rem' }}>
                                    <button className="btn" onClick={() => setSelectedPointIndex(Math.max(0, selectedPointIndex - 1))} disabled={selectedPointIndex === 0}>Back</button>
                                    <button className="btn" style={{ flex: 1 }} onClick={() => setSelectedPointIndex(Math.min(sampledPoints.length - 1, selectedPointIndex + 1))} disabled={selectedPointIndex === sampledPoints.length - 1}>Next Point</button>
                                </div>
                            </div>
                        </div>
                        <button className="modal-close" onClick={() => setShowModal(false)}>&times;</button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default App;

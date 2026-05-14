# Developer Guide: FFE Analysis Tool

This document provides a technical overview of the workspace and instructions for setting up the application for development.

## 🏗 Architecture
The project is built as a unified **Node.js + Express** backend and a **React (Vite)** frontend. In development, the Express server acts as a proxy for Vite, allowing for a single entry point.

### Key Components

#### 1. Backend (`index.js`)
- **Express Server**: Handles API requests and serves the frontend.
- **Google Earth Engine (GEE)**: Used for high-resolution elevation data extraction (USGS 3DEP).
- **Google Maps Roads API**: Snaps user-drawn points to the nearest roads for accurate pathing.
- **Gemini AI Integration**: Uses the `gemini-3-flash-preview` model to analyze Street View images and estimate the vertical offset from ground to the first floor.
- **Authentication**: Uses `google-auth-library` with Application Default Credentials (ADC).

#### 2. Frontend (`src/`)
- **React + Vite**: Modern, fast frontend framework.
- **Google Maps JavaScript API**: Renders the interactive map and Street View.
- **Terra-Draw**: Provides drawing tools for users to define paths on the map.
- **Recharts**: Visualizes elevation profiles and FFE results.
- **Lucide React**: Icon library for the UI.

#### 3. Infrastructure
- **Docker**: Configured for deployment to Google Cloud Run.
- **Scripts**:
  - `dev_local.sh`: Starts the development environment.
  - `test_local.sh`: Runs tests (if configured).

---

## ⚙️ Configuration Requirements

Before running or modifying the application, a new user must configure the environment:

### 1. Environment Variables
Create a `.env` file in the root directory based on `.env.example`:

```bash
# Google Maps API Key (must have Maps JS, Roads, and Street View enabled)
VITE_GOOGLE_MAPS_API_KEY=your_key_here

# Backend URL for local testing (use localhost in dev, or Cloud Run URL in production)
VITE_BACKEND_URL=http://localhost:8080

# Gemini API Key (from Google AI Studio)
GEMINI_API_KEY=your_key_here

# Google Cloud Project ID
GOOGLE_CLOUD_PROJECT=your_project_id_here

# Path to Service Account JSON (for Earth Engine)
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json
```

### 2. Google Cloud Setup
- **Enable APIs**: Earth Engine API, Google Maps Platform (Maps JS, Roads, Static Street View), and Generative AI API.
- **Service Account Creation**: 
  1. Go to the [Google Cloud Console](https://console.cloud.google.com/).
  2. Navigate to **IAM & Admin** > **Service Accounts**.
  3. Click **Create Service Account** and give it a descriptive name.
  4. Grant it the **Earth Engine Resource Viewer** role.
  5. Once created, click on the service account, go to the **Keys** tab, click **Add Key** > **Create new key** > **JSON**. 
  6. Save the downloaded file as `service-account.json` in the root folder of this project.
- **Earth Engine Access**: Ensure the service account email is registered/authorized to use Google Earth Engine.

### 3. Dependencies
Install the required packages:
```bash
npm install
```

---

## 🚀 Running the Application

### Development Mode
Runs both the backend and frontend with hot-reloading:
```bash
npm run dev
```
The app will typically be available at `http://localhost:8080`.

### Production Build
Build the frontend and start the production server:
```bash
npm run build
npm start
```

---

## 🛠 Modifying the Workspace

- **Backend Logic**: Modify `index.js` for API changes, GEE logic, or AI prompt adjustments.
- **Frontend UI**: Modify `src/App.jsx` for the main dashboard and map interactions.
- **Styling**: Update `src/index.css` for global styles and design tokens.

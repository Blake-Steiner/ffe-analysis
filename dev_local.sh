#!/bin/bash

# Configuration
PROJECT_ID="gmp-demos-483421"
SERVICE_ACCOUNT="ffe-917@gmp-demos-483421.iam.gserviceaccount.com"

echo "Using Project: $PROJECT_ID"
echo "Impersonating Service Account: $SERVICE_ACCOUNT"

# Run the dev server with ADC impersonation
echo "Starting dev server with service account impersonation..."
GOOGLE_APPLICATION_CREDENTIALS="" \
CLOUDSDK_CORE_PROJECT=$PROJECT_ID \
gcloud auth application-default login --impersonate-service-account=$SERVICE_ACCOUNT

# Start the application in dev mode
npm run dev

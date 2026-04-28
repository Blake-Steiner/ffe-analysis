FROM node:18-slim
WORKDIR /app

# Copy all files (including src, index.js, etc.)
COPY package*.json ./
RUN npm install

# Copy source
COPY . .

# Build frontend
RUN npm run build

# Expose port, set prod environment, and start
EXPOSE 8080
ENV NODE_ENV=production
CMD ["node", "index.js"]

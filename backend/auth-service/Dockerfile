FROM node:20-alpine

WORKDIR /app

COPY package*.json ./

RUN npm install

COPY . .

EXPOSE 5005

# Start the service
CMD ["npm", "run", "dev"]

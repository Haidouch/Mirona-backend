// src/config/swagger.ts
import swaggerJsdoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { Express } from "express";

const options = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "Profile API",
      version: "1.0.0",
      description: "API documentation for Profile App",
    },
    servers: [
      {
        url: "http://localhost:5002/api",
      },
    ],
  },
  apis: ["./src/routes/*.ts"], // adjust path based on your project
};

const swaggerSpec = swaggerJsdoc(options);

export default (app: Express) => {
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
};

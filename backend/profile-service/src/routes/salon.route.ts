import { Router } from "express";
import {
  createSalonProfile,
  getSalonProfile,
  updateSalonProfile,
  deleteSalonProfile,
  getSalonBarbers,
  getSalonReservations,
  createSalonService,
  getSalonServices,
  updateSalonService,
  deleteSalonService,
  createSalonServiceCategory,
  deleteSalonServiceCategory,
  getSalonServiceCategories,
  updateSalonServiceCategory,
} from "../controllers/salon.controller";
import authenticateToken from "../middlewares/profile.middleware";
import swagger from "../middlewares/swagger";

const router = Router();

/** 
 * @swagger
 * /salon/profile:
 *   post:  
 *     summary: Create salon profile
 *     tags: [Salon]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, phone]
 *             properties:
 *               name:
 *                 type: string
 *               address:
 *                 type: string
 *               city:
 *                 type: string
 *               phone:
 *                 type: string
 *               about:
 *                 type: string
 *               status:
 *                 type: string
 *                 enum: [open, close]
 *               opening_time:
 *                 type: string
 *                 format: time
 *               closing_time:
 *                 type: string
 *                 format: time
 *     responses:
 *       201: 
 *         description: Salon profile created 
 */
router.post("/profile", authenticateToken, createSalonProfile);

/**
 * @swagger
 * /salon/profile:
 *   get:
 *     summary: Get salon profile
 *     tags: [Salon]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Salon profile retrieved
 */
router.get("/profile", authenticateToken, getSalonProfile);

/**
 * @swagger
 * /salon/profile:
 *   put:
 *     summary: Update salon profile
 *     tags: [Salon]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               address:
 *                 type: string
 *               city:
 *                 type: string
 *               phone:
 *                 type: string
 *               about:
 *                 type: string
 *               status:
 *                 type: string
 *                 enum: [open, close]
 *               opening_time:
 *                 type: string
 *                 format: time
 *               closing_time:
 *                 type: string
 *                 format: time
 *     responses:
 *       200:
 *         description: Salon profile updated
 */
router.put("/profile", authenticateToken, updateSalonProfile);

/**
 * @swagger
 * /salon/profile:
 *   delete:
 *     summary: Delete salon profile
 *     tags: [Salon]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Salon profile deleted
 */
router.delete("/profile", authenticateToken, deleteSalonProfile);

// ----------------- SALON SERVICES -----------------

/**
 * @swagger
 * /salon/{id}/services:
 *   post:
 *     summary: Create a service for the salon
 *     tags: [Salon Services]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, price, duration_minutes]
 *             properties:
 *               name:
 *                 type: string
 *               price:
 *                 type: number
 *               duration_minutes:
 *                 type: integer
 *               description:
 *                 type: string
 *               category_id:
 *                 type: integer
 *     responses:
 *       201:
 *         description: Salon service created
 */
router.post("/:id/services", authenticateToken, createSalonService);

/**
 * @swagger
 * /salon/{id}/services:
 *   get:
 *     summary: Get salon services
 *     tags: [Salon Services]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of services
 */
router.get("/:id/services", authenticateToken, getSalonServices);

/**
 * @swagger
 * /salon/{id}/services/{serviceId}:
 *   put:
 *     summary: Update a salon service
 *     tags: [Salon Services]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *       - in: path
 *         name: serviceId
 *         required: true
 *         description: Service ID
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               price:
 *                 type: number
 *               duration_minutes:
 *                 type: integer
 *               description:
 *                 type: string
 *               category_id:
 *                 type: integer
 *     responses:
 *       200:
 *         description: Salon service updated
 */
router.put("/:id/services/:serviceId", authenticateToken, updateSalonService);

/**
 * @swagger
 * /salon/{id}/services/{serviceId}:
 *   delete:
 *     summary: Delete a salon service
 *     tags: [Salon Services]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *       - in: path
 *         name: serviceId
 *         required: true
 *         description: Service ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Salon service deleted
 */
router.delete("/:id/services/:serviceId", authenticateToken, deleteSalonService);

// ----------------- SALON SERVICE CATEGORIES -----------------

/**
 * @swagger
 * /salon/{id}/service-categories:
 *   post:
 *     summary: Create a service category for the salon
 *     tags: [Salon Service Categories]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       201:
 *         description: Service category created
 */
router.post("/:id/service-categories", authenticateToken, createSalonServiceCategory);

/**
 * @swagger
 * /salon/{id}/service-categories:
 *   get:
 *     summary: Get salon service categories
 *     tags: [Salon Service Categories]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of service categories
 */
router.get("/:id/service-categories", authenticateToken, getSalonServiceCategories);

/**
 * @swagger
 * /salon/{id}/service-categories/{categoryId}:
 *   put:
 *     summary: Update a service category
 *     tags: [Salon Service Categories]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *       - in: path
 *         name: categoryId
 *         required: true
 *         description: Service Category ID
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       200:
 *         description: Service category updated
 */
router.put("/:id/service-categories/:categoryId", authenticateToken, updateSalonServiceCategory);

/**
 * @swagger
 * /salon/{id}/service-categories/{categoryId}:
 *   delete:
 *     summary: Delete a service category
 *     tags: [Salon Service Categories]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Salon ID
 *         schema:
 *           type: integer
 *       - in: path
 *         name: categoryId
 *         required: true
 *         description: Service Category ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Service category deleted
 */
router.delete("/:id/service-categories/:categoryId", authenticateToken, deleteSalonServiceCategory);

// ----------------- OPTIONAL RELATIONS -----------------

/**
 * @swagger
 * /salon/profile/{id}/barbers:
 *   get:
 *     summary: Get barbers working in a salon
 *     tags: [Salon Relations]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of barbers
 */
router.get("/profile/:id/barbers", authenticateToken, getSalonBarbers);

/**
 * @swagger
 * /salon/profile/{id}/reservations:
 *   get:
 *     summary: Get salon reservations
 *     tags: [Salon Relations]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of reservations
 */
router.get("/profile/:id/reservations", authenticateToken, getSalonReservations);

export default router;
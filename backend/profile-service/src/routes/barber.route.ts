import { Router } from "express";
import {
  createBarberProfile,
  getBarberProfile,
  updateBarberProfile,
  deleteBarberProfile,
  getBarberReservations,
  getBarberSalon,
} from "../controllers/barber.controller";
import authenticateToken from "../middlewares/profile.middleware";

const router = Router();

// ----------------- BARBER PROFILE -----------------

/**
 * @swagger
 * /barber/profile:
 *   post:
 *     summary: Create barber profile
 *     tags: [Barber]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               salon_id:
 *                 type: integer
 *               specialty:
 *                 type: string
 *               bio:
 *                 type: string
 *               experience_years:
 *                 type: integer
 *     responses:
 *       201:
 *         description: Barber profile created
 */
router.post("/profile", authenticateToken, createBarberProfile);

/**
 * @swagger
 * /barber/profile:
 *   get:
 *     summary: Get barber profile
 *     tags: [Barber]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Barber profile retrieved
 */
router.get("/profile", authenticateToken, getBarberProfile);

/**
 * @swagger
 * /barber/profile:
 *   put:
 *     summary: Update barber profile
 *     tags: [Barber]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               salon_id:
 *                 type: integer
 *               specialty:
 *                 type: string
 *               bio:
 *                 type: string
 *               experience_years:
 *                 type: integer
 *     responses:
 *       200:
 *         description: Barber profile updated
 */
router.put("/profile", authenticateToken, updateBarberProfile);

/**
 * @swagger
 * /barber/profile:
 *   delete:
 *     summary: Delete barber profile
 *     tags: [Barber]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Barber profile deleted
 */
router.delete("/profile", authenticateToken, deleteBarberProfile);

// ----------------- BARBER RELATIONS -----------------

/**
 * @swagger
 * /barber/profile/{id}/salon:
 *   get:
 *     summary: Get the salon where the barber works
 *     tags: [Barber Relations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Barber ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Salon information retrieved
 */
router.get("/profile/:id/salon", authenticateToken, getBarberSalon);

/**
 * @swagger
 * /barber/profile/{id}/reservations:
 *   get:
 *     summary: Get barber reservations
 *     tags: [Barber Relations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Barber ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of reservations
 */
router.get("/profile/:id/reservations", authenticateToken, getBarberReservations);

export default router;

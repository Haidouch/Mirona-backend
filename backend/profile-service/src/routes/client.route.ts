import { Router } from "express";
import {
  getClientProfile,
  updateClientProfile,
  deleteClientProfile,
  getClientReservations,
  getClientReviews,
} from "../controllers/client.controller";
import authenticateToken from "../middlewares/profile.middleware";

const router = Router();

// ----------------- CLIENT PROFILE -----------------

/**
 * @swagger
 * /client/profile:
 *   get:
 *     summary: Get client profile
 *     tags: [Client]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Client profile retrieved
 */
router.get("/profile", authenticateToken, getClientProfile);

/**
 * @swagger
 * /client/profile:
 *   put:
 *     summary: Update client profile
 *     tags: [Client]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               user_name:
 *                 type: string
 *               email:
 *                 type: string
 *               phone:
 *                 type: string
 *     responses:
 *       200:
 *         description: Client profile updated
 */
router.put("/profile", authenticateToken, updateClientProfile);

/**
 * @swagger
 * /client/profile:
 *   delete:
 *     summary: Delete client profile
 *     tags: [Client]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Client profile deleted
 */
router.delete("/profile", authenticateToken, deleteClientProfile);

// ----------------- CLIENT RELATIONS -----------------

/**
 * @swagger
 * /client/profile/{id}/reservations:
 *   get:
 *     summary: Get client reservations
 *     tags: [Client Relations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Client ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of reservations
 */
router.get("/profile/:id/reservations", authenticateToken, getClientReservations);

/**
 * @swagger
 * /client/profile/{id}/reviews:
 *   get:
 *     summary: Get client reviews
 *     tags: [Client Relations]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Client ID
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of reviews
 */
router.get("/profile/:id/reviews", authenticateToken, getClientReviews);

export default router;

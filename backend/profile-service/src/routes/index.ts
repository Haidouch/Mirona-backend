import { Router } from "express";
import clientRoute from "./client.route"
import barberRoute from "./barber.route"
import salonRoute from "./salon.route";

const router = Router();

router.use("/client", clientRoute);
router.use("/barber", barberRoute);
router.use("/salon", salonRoute);

export default router;

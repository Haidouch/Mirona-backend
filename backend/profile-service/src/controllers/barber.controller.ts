import { Request, Response } from "express";
import { profileModel } from "../models/barber.model";

// POST /profile/barber
export const createBarberProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  const { salon_id, specialty, bio, experience_years } = req.body;
  profileModel.createBarber(userId, { salon_id, specialty, bio, experience_years }, (err: any, barber: any) => {
    if (err) return res.status(500).json({ message: "Error creating barber profile", error: err });
    return res.json({ message: "Barber profile created", barber });
  });
};

// GET /profile/barber
export const getBarberProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  profileModel.getBarberByUser(userId, (err: any, barber: any) => {
    if (err) return res.status(500).json({ message: "Error fetching barber profile", error: err });
    if (!barber) return res.status(404).json({ message: "Barber not found" });
    return res.json(barber);
  });
};

// PUT /profile/barber
export const updateBarberProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  const { specialty, bio, experience_years, salon_id } = req.body;
  profileModel.updateBarber(userId, { specialty, bio, experience_years, salon_id }, (err: any, barber: any) => {
    if (err) return res.status(500).json({ message: "Error updating barber profile", error: err });
    return res.json({ message: "Barber profile updated", barber });
  });
};

// DELETE /profile/barber
export const deleteBarberProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  profileModel.deleteBarber(userId, (err: any) => {
    if (err) return res.status(500).json({ message: "Error deleting barber profile", error: err });
    return res.json({ message: "Barber profile deleted" });
  });
};

// GET /profile/barber/:id/salon
export const getBarberSalon = async (req: any, res: Response) => {
  const barberId = req.params.id;
  profileModel.getSalonByBarber(barberId, (err: any, salon: any) => {
    if (err) return res.status(500).json({ message: "Error fetching salon", error: err });
    if(!salon) return res.status(404).json({ message: "Salon not found" });
    return res.json(salon);
  });
};

// GET /profile/barber/:id/reservations
export const getBarberReservations = async (req: any, res: Response) => {
  const barberId = req.params.id;
  profileModel.getReservationsByBarber(barberId, (err: any, reservations: any) => {
    if (err) return res.status(500).json({ message: "Error fetching reservations", error: err });
    if(!reservations.length) return res.status(404).json({ message: "Reservations not found" });
    return res.json(reservations);
  });
};
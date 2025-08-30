import { Request, Response } from "express";
import { profileModel } from "../models/client.model";

// GET /profile/client
export const getClientProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  profileModel.getClientByUser(userId, (err: any, client: any) => {
    if (err) return res.status(500).json({ message: "Error fetching client profile", error: err });
    if (!client) return res.status(404).json({ message: "Client not found" });
    return res.json(client);
  });
};

// PUT /profile/client
export const updateClientProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  const { full_name, phone, email } = req.body;
  profileModel.updateClient(userId, { full_name, phone, email }, (err: any, client: any) => {
    if (err) return res.status(500).json({ message: "Error updating client profile", error: err });
    return res.json({ message: "Client profile updated", client });
  });
};

// DELETE /profile/client (only deletes extra relations)
export const deleteClientProfile = async (req: any, res: Response) => {
  const userId = req.user.id;
  profileModel.deleteClient(userId, (err: any) => {
    if (err) return res.status(500).json({ message: "Error deleting client profile", error: err });
    return res.json({ message: "Client relations deleted" });
  });
};

// GET /profile/client/:id/reservations
export const getClientReservations = async (req: any, res: Response) => {
  const userId = req.params.id;
  profileModel.getReservationsByClient(userId, (err: any, reservations: any) => {
    if (err) return res.status(500).json({ message: "Error fetching reservations", error: err });
    if(!reservations.length) return res.status(201).json({ message: "no reservations yet"});
    return res.json(reservations);
  });
};

// GET /profile/client/:id/reviews
export const getClientReviews = async (req: any, res: Response) => {
  const userId = req.params.id; // user id
  profileModel.getReviewsByClient(userId, (err: any, reviews: any) => {
    if (err) return res.status(500).json({ message: "Error fetching reviews", error: err });
    if(!reviews.length) return res.status(201).json({ message: "no reviews yet"});
    return res.json(reviews);
  });
};

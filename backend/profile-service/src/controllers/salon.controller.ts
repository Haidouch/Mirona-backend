import { Request, Response } from "express";
import { profileModel } from "../models/salon.model";

// POST /profile/salon
export const createSalonProfile = async (req: any, res: Response) => {
  const managerId = req.user.id;
  const { name, address, city, about, phone, opening_time, closing_time } = req.body;
  profileModel.createSalon(managerId, { name, address, city, about, phone, opening_time, closing_time }, (err: any, salon: any) => {
    if (err) return res.status(500).json({ message: "Error creating salon profile", error: err });
    return res.json({ message: "Salon profile created", salon });
  });
};
// GET /profile/salon
export const getSalonProfile = async (req: any, res: Response) => {
  const managerId = req.user.id;
  profileModel.getSalonByManager(managerId, (err: any, salon: any) => {
    if (err) return res.status(500).json({ message: "Error fetching salon profile", error: err });
    if (!salon) return res.status(404).json({ message: "Salon not found" });
    return res.json(salon);
  });
};
// PUT /profile/salon
export const updateSalonProfile = async (req: any, res: Response) => {
  const managerId = req.user.id;
  const { name, address, city, about, phone, status, opening_time, closing_time } = req.body;
  profileModel.updateSalon(managerId, { name, address, city, about, phone, status, opening_time, closing_time }, (err: any, salon: any) => {
    if (err) return res.status(500).json({ message: "Error updating salon profile", error: err });
    return res.json({ message: "Salon profile updated", salon });
  });
};
// DELETE /profile/salon
export const deleteSalonProfile = async (req: any, res: Response) => {
  const managerId = req.user.id;
  profileModel.deleteSalon(managerId, (err: any) => {
    if (err) return res.status(500).json({ message: "Error deleting salon profile", error: err });
    return res.json({ message: "Salon profile deleted" });
  });
};
// GET /profile/salon/:id/barbers
export const getSalonBarbers = async (req: any, res: Response) => {
  const salonId = req.params.id;
  profileModel.getBarbersBySalon(salonId, (err: any, barbers: any) => {
    if (err) return res.status(500).json({ message: "Error fetching barbers", error: err });
    if (!barbers.length) return res.status(404).json({ message: "No barbers found for this salon" });
    return res.json(barbers);
  });
};
// GET /profile/salon/:id/reservations
export const getSalonReservations = async (req: any, res: Response) => {
  const salonId = req.params.id;
  profileModel.getReservationsBySalon(salonId, (err: any, reservations: any) => {
    if (err) return res.status(500).json({ message: "Error fetching reservations", error: err });
    if (!reservations.length) return res.status(404).json({ message: "No reservations found for this salon" });
    return res.json(reservations);
  });
};


// Salon Services
// POST /profile/salon/:id/services
export const createSalonService = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const { name, description, price, duration, categoryId } = req.body;
  profileModel.createService(salonId, { name, description, price, duration, categoryId }, (err: any, service: any) => {
    if (err) return res.status(500).json({ message: "Error creating service", error: err });
    return res.json({ message: "Service created", service });
  });
};
// GET /profile/salon/:id/services
export const getSalonServices = async (req: any, res: Response) => {
  const salonId = req.params.id;
  profileModel.getServicesBySalon(salonId, (err: any, services: any) => {
    if (err) return res.status(500).json({ message: "Error fetching services", error: err });
    if (!services.length) return res.status(404).json({ message: "No services found for this salon" });
    return res.json(services);
  });
};
// PUT /profile/salon/:id/services/:serviceId
export const updateSalonService = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const serviceId = req.params.serviceId;
  const { name, description, price, duration } = req.body;
  profileModel.updateService(salonId, serviceId, { name, description, price, duration }, (err: any, service: any) => {
    if (err) return res.status(500).json({ message: "Error updating service", error: err });
    return res.json({ message: "Service updated", service });
  });
};
// DELETE /profile/salon/:id/services/:serviceId
export const deleteSalonService = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const serviceId = req.params.serviceId;
  profileModel.deleteService(salonId, serviceId, (err: any) => {
    if (err) return res.status(500).json({ message: "Error deleting service", error: err });
    return res.json({ message: "Service deleted" });
  });
};


// Salon Service Categories
// POST /profile/salon/:id/service-categories
export const createSalonServiceCategory = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const { name, description } = req.body;
  profileModel.createServiceCategory(salonId, { name, description }, (err: any, category: any) => {
    if (err) return res.status(500).json({ message: "Error creating service category", error: err });
    return res.json({ message: "Service category created", category });
  });
};
// GET /profile/salon/:id/service-categories
export const getSalonServiceCategories = async (req: any, res: Response) => {
  const salonId = req.params.id;
  profileModel.getServiceCategoriesBySalon(salonId, (err: any, categories: any) => {
    if (err) return res.status(500).json({ message: "Error fetching service categories", error: err });
    if (!categories.length) return res.status(404).json({ message: "No service categories found for this salon" });
    return res.json(categories);
  });
};
// PUT /profile/salon/:id/service-categories/:categoryId
export const updateSalonServiceCategory = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const categoryId = req.params.categoryId;
  const { name, description } = req.body;
  profileModel.updateServiceCategory(salonId, categoryId, { name, description }, (err: any, category: any) => {
    if (err) return res.status(500).json({ message: "Error updating service category", error: err });
    return res.json({ message: "Service category updated", category });
  });
};
// DELETE /profile/salon/:id/service-categories/:categoryId
export const deleteSalonServiceCategory = async (req: any, res: Response) => {
  const salonId = req.params.id;
  const categoryId = req.params.categoryId;
  profileModel.deleteServiceCategory(salonId, categoryId, (err: any) => {
    if (err) return res.status(500).json({ message: "Error deleting service category", error: err });
    return res.json({ message: "Service category deleted" });
  });
};

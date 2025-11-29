import Joi from "joi";

export interface ValidationResult {
  valid: boolean;
  message?: string;
}

/** Common email schema */
const emailSchema = Joi.string().email().required().messages({
  "string.empty": "Email is required",
  "string.email": "Invalid email format",
});

/** Registration */
const registerSchema = Joi.object({
  user_name: Joi.string().min(2).required().messages({
    "string.empty": "Name is required",
    "string.min": "Name must be at least 2 characters",
  }),
  email: emailSchema,
  phone: Joi.string()
    .pattern(/^[0-9]{8,15}$/)
    .required()
    .messages({
      "string.empty": "Phone is required",
      "string.pattern.base": "Phone must be between 8 and 15 digits",
  }),
  password: Joi.string().min(8).required().messages({
    "string.empty": "Password is required",
    "string.min": "Password must be at least 8 characters",
  }),
  role: Joi.string().valid("user", "admin", "super_admin").required().messages({
    "any.only": "Role must be user, barber, or salon",
  }),
});

/** Login */
const loginSchema = Joi.object({
  email: emailSchema,
  password: Joi.string().required().messages({
    "string.empty": "Password is required",
  }),
});

/** OTP Verification */
const otpSchema = Joi.object({
  email: emailSchema,
  otp: Joi.string().length(6).required().messages({
    "string.empty": "OTP is required",
    "string.length": "OTP must be 6 digits",
  }),
});

/** Social Login */
const socialLoginSchema = Joi.object({
  email: emailSchema,
  provider: Joi.string().valid("facebook", "apple", "google").required().messages({
    "any.only": "Provider must be facebook, apple, or google",
  }),
  social_id: Joi.string().required().messages({
    "string.empty": "Social ID is required",
  }),
});

/** Forgot Password */
const forgotPasswordSchema = Joi.object({
  email: emailSchema,
  method: Joi.string().valid("email", "sms").required().messages({
    "any.only": "Method must be email or sms",
  }),
});

/** Generic validation function */
const validate = (schema: Joi.ObjectSchema, data: any): ValidationResult => {
  const { error } = schema.validate(data);
  if (error) return { valid: false, message: (error.details[0] as any).message };
  return { valid: true };
};

/** Exported Validators */
export const validateRegister = (data: any) => validate(registerSchema, data);
export const validateLogin = (data: any) => validate(loginSchema, data);
export const validateOTP = (data: any) => validate(otpSchema, data);
export const validateSocialLogin = (data: any) => validate(socialLoginSchema, data);
export const validateForgotPassword = (data: any) => validate(forgotPasswordSchema, data);

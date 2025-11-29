/**
 * Email Templates Service
 * Responsibility: Generate email HTML templates for different authentication flows
 */

export interface EmailTemplate {
    subject: string;
    html: string;
}

export const generateVerificationEmailTemplate = (userName: string, otp: string): EmailTemplate => {
    return {
        subject: "Verify Your Account - OTP",
        html: `
            <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                    <!-- Logo -->
                    <div style="text-align: center; margin-bottom: 20px;">
                        <img src="url" alt="Company Logo" width="150" style="border-radius: 8px;">
                    </div>
                    
                    <!-- Title -->
                    <h2 style="color: #333; text-align: center;">Welcome ${userName}!</h2>
                    <p style="font-size: 16px; color: #555; text-align: center;">
                        Please use this OTP to verify your account:
                    </p>
                    
                    <!-- OTP Box -->
                    <div style="text-align: center; margin: 30px 0;">
                        <span style="display: inline-block; background: #dc3545; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                            ${otp}
                        </span>
                    </div>
                    
                    <!-- Footer -->
                    <p style="font-size: 14px; color: #777; text-align: center;">
                        If you didn't request a verification code, please ignore this email.<br><br>
                        &copy; ${new Date().getFullYear()} Mirrona. All rights reserved.
                    </p>
                </div>
            </div>
        `,
    };
};

export const generateLoginEmailTemplate = (userName: string, otp: string): EmailTemplate => {
    return {
        subject: "OTP for Login",
        html: `
            <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                    <!-- Logo -->
                    <div style="text-align: center; margin-bottom: 20px;">
                        <img src="https://yourdomain.com/logo.png" alt="Company Logo" width="150" style="border-radius: 8px;">
                    </div>
                    
                    <!-- Title -->
                    <h2 style="color: #333; text-align: center;">Your OTP Code</h2>
                    <p style="font-size: 16px; color: #555; text-align: center;">
                        Hello ${userName},<br><br>
                        Use the OTP below to log in securely:
                    </p>
                    
                    <!-- OTP Box -->
                    <div style="text-align: center; margin: 30px 0;">
                        <span style="display: inline-block; background: #007bff; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                            ${otp}
                        </span>
                    </div>
                    
                    <!-- Footer -->
                    <p style="font-size: 14px; color: #777; text-align: center;">
                        If you didn't request this, you can safely ignore this email.<br><br>
                        &copy; ${new Date().getFullYear()} Mirrona. All rights reserved.
                    </p>
                </div>
            </div>
        `,
    };
};

export const generatePasswordResetEmailTemplate = (userName: string, otp: string): EmailTemplate => {
    return {
        subject: "OTP for Password Reset",
        html: `
            <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                    <!-- Logo -->
                    <div style="text-align: center; margin-bottom: 20px;">
                        <img src="https://yourdomain.com/logo.png" alt="Company Logo" width="150" style="border-radius: 8px;">
                    </div>
                    
                    <!-- Title -->
                    <h2 style="color: #333; text-align: center;">Password Reset OTP</h2>
                    <p style="font-size: 16px; color: #555; text-align: center;">
                        Hello ${userName},<br><br>
                        Use the OTP below to reset your password securely:
                    </p>
                    
                    <!-- OTP Box -->
                    <div style="text-align: center; margin: 30px 0;">
                        <span style="display: inline-block; background: #dc3545; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                            ${otp}
                        </span>
                    </div>
                    
                    <!-- Footer -->
                    <p style="font-size: 14px; color: #777; text-align: center;">
                        If you didn't request a password reset, please ignore this email.<br><br>
                        &copy; ${new Date().getFullYear()} Mirrona. All rights reserved.
                    </p>
                </div>
            </div>
        `,
    };
};

import nodemailer from 'nodemailer';

/**
 * Email Service
 * Responsibility: Send emails using configured email transport
 */

let transporter: any = null;

const getTransporter = () => {
    if (!transporter) {
        transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
            },
        });
    }
    return transporter;
};

// Export for testing purposes
export const setTransporter = (mockTransporter: any) => {
    transporter = mockTransporter;
};

export const sendEmail = async (
    to: string,
    subject: string,
    html: string
): Promise<void> => {
    try {
        const emailTransporter = getTransporter();
        await emailTransporter.sendMail({
            from: process.env.EMAIL_USER,
            to,
            subject,
            html,
        });
    } catch (error) {
        console.error(`Failed to send email to ${to}:`, error);
        throw error;
    }
};

import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { sendEmail, setTransporter } from '../services/email.service';

describe('Email Service', () => {
  let sendMailMock: any;
  let mockTransporter: any;

  beforeEach(() => {
    // Reset all mocks before each test
    jest.clearAllMocks();

    // Create sendMail mock
    sendMailMock = jest.fn().mockResolvedValue({ messageId: '12345' });

    // Create transporter mock
    mockTransporter = {
      sendMail: sendMailMock,
    };

    // Set the mock transporter
    setTransporter(mockTransporter);
  });

  afterEach(() => {
    jest.clearAllMocks();
    setTransporter(null);
  });

  /**
   * Test Suite: Email Sending Functionality
   */
  describe('sendEmail', () => {
    it('should send email successfully with valid parameters', async () => {
      const testData = {
        to: 'test@example.com',
        subject: 'Test Subject',
        html: '<h1>Test Email</h1><p>This is a test email</p>',
      };

      await sendEmail(testData.to, testData.subject, testData.html);

      expect(sendMailMock).toHaveBeenCalledTimes(1);
      expect(sendMailMock).toHaveBeenCalledWith({
        from: process.env.EMAIL_USER,
        to: testData.to,
        subject: testData.subject,
        html: testData.html,
      });
    });

    it('should send email to multiple recipients', async () => {
      const testData = {
        to: 'user1@example.com, user2@example.com',
        subject: 'Bulk Email',
        html: '<h1>Bulk Email</h1>',
      };

      await sendEmail(testData.to, testData.subject, testData.html);

      expect(sendMailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: testData.to,
          subject: testData.subject,
        })
      );
    });

    it('should use environment variables for email configuration', async () => {
      const emailUser = process.env.EMAIL_USER;
      const testData = {
        to: 'test@example.com',
        subject: 'Test',
        html: 'Test',
      };

      await sendEmail(testData.to, testData.subject, testData.html);

      const callArgs = sendMailMock.mock.calls[0][0] as any;
      expect(callArgs.from).toBe(emailUser);
    });

    it('should handle email with special HTML content', async () => {
      const testData = {
        to: 'test@example.com',
        subject: 'OTP Verification',
        html: `
          <div style="font-family: Arial, sans-serif;">
            <h2>Your OTP Code</h2>
            <p>Your OTP is: <strong>123456</strong></p>
            <p>This code expires in 10 minutes</p>
          </div>
        `,
      };

      await sendEmail(testData.to, testData.subject, testData.html);

      expect(sendMailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          html: testData.html,
        })
      );
    });

    it('should handle email with complex subjects', async () => {
      const testData = {
        to: 'test@example.com',
        subject: 'Password Reset - Action Required [2025-11-27]',
        html: '<p>Reset your password</p>',
      };

      await sendEmail(testData.to, testData.subject, testData.html);

      expect(sendMailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: testData.subject,
        })
      );
    });
  });

  /**
   * Test Suite: Error Handling
   */
  describe('Error Handling', () => {
    it('should throw error when email service fails', async () => {
      const errorMessage = 'SMTP connection failed';
      (sendMailMock.mockRejectedValueOnce as any)(new Error(errorMessage));

      const testData = {
        to: 'test@example.com',
        subject: 'Test',
        html: 'Test',
      };

      await expect(sendEmail(testData.to, testData.subject, testData.html)).rejects.toThrow(
        errorMessage
      );
    });

    it('should handle network errors gracefully', async () => {
      const networkError = new Error('Network timeout');
      (sendMailMock.mockRejectedValueOnce as any)(networkError);

      await expect(
        sendEmail('test@example.com', 'Test', 'Test content')
      ).rejects.toThrow('Network timeout');
    });

    it('should handle authentication errors', async () => {
      const authError = new Error('Invalid email credentials');
      (sendMailMock.mockRejectedValueOnce as any)(authError);

      await expect(
        sendEmail('test@example.com', 'Test', 'Test content')
      ).rejects.toThrow('Invalid email credentials');
    });

    it('should handle invalid email address format', async () => {
      const invalidEmail = 'not-a-valid-email';
      const validationError = new Error('Invalid email format');
      (sendMailMock.mockRejectedValueOnce as any)(validationError);

      await expect(
        sendEmail(invalidEmail, 'Test', 'Test content')
      ).rejects.toThrow('Invalid email format');
    });
  });

  /**
   * Test Suite: Parameter Validation
   */
  describe('Parameter Validation', () => {
    it('should send email with valid email address', async () => {
      const validEmail = 'user@example.com';

      await sendEmail(validEmail, 'Subject', 'Content');

      const callArgs = sendMailMock.mock.calls[0][0] as any;
      expect(callArgs.to).toBe(validEmail);
    });

    it('should handle emails with special characters in subject', async () => {
      const specialSubject = 'Your Account: Test™ - Password [Reset]';

      await sendEmail('test@example.com', specialSubject, 'Content');

      const callArgs = sendMailMock.mock.calls[0][0] as any;
      expect(callArgs.subject).toBe(specialSubject);
    });

    it('should handle HTML emails with various formatting', async () => {
      const htmlContent = `
        <html>
          <body style="background-color: #f5f5f5;">
            <p style="color: #333;">Welcome!</p>
            <a href="https://example.com">Click here</a>
          </body>
        </html>
      `;

      await sendEmail('test@example.com', 'Welcome', htmlContent);

      const callArgs = sendMailMock.mock.calls[0][0] as any;
      expect(callArgs.html).toContain('Welcome');
    });

    it('should handle empty HTML content', async () => {
      await sendEmail('test@example.com', 'Empty Content', '');

      expect(sendMailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          html: '',
        })
      );
    });
  });

  /**
   * Test Suite: Mock Verification
   */
  describe('Mock Verification', () => {
    it('should call sendMail exactly once per email', async () => {
      await sendEmail('test1@example.com', 'Test 1', 'Content 1');
      await sendEmail('test2@example.com', 'Test 2', 'Content 2');

      expect(sendMailMock).toHaveBeenCalledTimes(2);
    });

    it('should include all required email properties in sendMail call', async () => {
      await sendEmail('test@example.com', 'Test Subject', '<p>Test HTML</p>');

      const callArgs = sendMailMock.mock.calls[0][0] as any;
      expect(callArgs).toHaveProperty('from');
      expect(callArgs).toHaveProperty('to');
      expect(callArgs).toHaveProperty('subject');
      expect(callArgs).toHaveProperty('html');
    });
  });
});

import { OAuth2Client } from 'google-auth-library';
import { AppError, unauthorized } from '@mirona/shared';

export interface GoogleIdentity {
  googleId: string;
  email: string | null;
  emailVerified: boolean;
  name: string;
}

export interface GoogleVerifier {
  verify(idToken: string): Promise<GoogleIdentity>;
}

// Checks the ID token the mobile/web app got from Google Sign-In (signature, audience, expiry).
export class GoogleIdTokenVerifier implements GoogleVerifier {
  private readonly client = new OAuth2Client();

  constructor(private readonly clientId: string) {}

  async verify(idToken: string): Promise<GoogleIdentity> {
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: this.clientId });
      const payload = ticket.getPayload();
      if (!payload?.sub) throw new Error('no subject');
      return {
        googleId: payload.sub,
        email: payload.email ?? null,
        emailVerified: payload.email_verified === true,
        name: payload.name ?? payload.email ?? 'Google user',
      };
    } catch {
      throw unauthorized('Google sign-in could not be verified', 'INVALID_GOOGLE_TOKEN');
    }
  }
}

export class DisabledGoogleVerifier implements GoogleVerifier {
  async verify(): Promise<GoogleIdentity> {
    throw new AppError(503, 'GOOGLE_SIGNIN_DISABLED', 'Google sign-in is not configured');
  }
}

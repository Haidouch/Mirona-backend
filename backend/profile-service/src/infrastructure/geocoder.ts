import { validationError } from '@mirona/shared';

export interface Coordinates {
  lat: number;
  lon: number;
}

export interface Geocoder {
  locate(address: string, city: string | null, country: string): Promise<Coordinates>;
}

// OpenStreetMap Nominatim (or a compatible server). Their usage policy asks for an identifying User-Agent.
export class NominatimGeocoder implements Geocoder {
  constructor(private readonly baseUrl: string) {}

  async locate(address: string, city: string | null, country: string): Promise<Coordinates> {
    const query = new URLSearchParams({
      q: [address, city].filter(Boolean).join(', '),
      countrycodes: country.toLowerCase(),
      format: 'json',
      limit: '1',
    });
    const response = await fetch(`${this.baseUrl}/search?${query}`, {
      headers: { 'User-Agent': 'Mirona/1.0 (profile-service)' },
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    const results = response?.ok ? ((await response.json()) as { lat: string; lon: string }[]) : [];
    const first = results[0];
    if (!first)
      throw validationError([{ field: 'address', message: 'could not be located, send lat and lon' }]);
    return { lat: Number(first.lat), lon: Number(first.lon) };
  }
}

export class NoGeocoder implements Geocoder {
  async locate(): Promise<Coordinates> {
    throw validationError([{ field: 'lat', message: 'lat and lon are required' }]);
  }
}

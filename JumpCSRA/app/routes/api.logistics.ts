import type { LoaderFunctionArgs } from 'react-router';

export async function loader({ request }: LoaderFunctionArgs) {
  const dashboard = process.env.BOOKING_CONTRACT_DASHBOARD_URL || 'http://127.0.0.1:4000';
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const response = await fetch(new URL('/api/logistics', dashboard), {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      redirect: 'error',
    });
    if (response.ok) return Response.json(await response.json(), { headers });
  } catch {
    // Treat an unavailable dashboard the same as an unsuccessful response.
  }
  return Response.json({ error: 'Logistics settings are temporarily unavailable.' }, { status: 503, headers });
}


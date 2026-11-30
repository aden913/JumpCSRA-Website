export async function bookingContractRequest(body: object) {
  const dashboard = process.env.BOOKING_CONTRACT_DASHBOARD_URL || 'http://127.0.0.1:4000';
  try {
    const response = await fetch(new URL('/api/booking-contract', dashboard), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    return { status: 503, body: { error: 'Booking contracts are temporarily unavailable. Please try again.' } };
  }
}

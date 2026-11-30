import { useCallback, useState } from 'react';
import { data, useFetcher, useLoaderData, useSearchParams } from 'react-router';
import ContractSigning from '../components/ContractSigning';
import { bookingContractRequest } from '../utils/bookingContract.server';

const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
export const headers = () => privateHeaders;

export async function loader({ request }: { request: Request }) {
  const invite = new URL(request.url).searchParams.get('invite');
  const result = await bookingContractRequest({ action: 'open', invite });
  return data(result.body, { status: result.status, headers: privateHeaders });
}

export async function action({ request }: { request: Request }) {
  const form = await request.formData();
  const result = await bookingContractRequest({
    action: 'sign',
    invite: form.get('invite'),
    revision: form.get('revision'),
    signature: form.get('signature'),
    initials: form.get('initials'),
    initialed: form.getAll('initialed'),
  });
  return data(result.body, { status: result.status, headers: privateHeaders });
}

type Signature = { sections: { id: string; isInitialed: boolean }[]; signature: string; initials: string };

export default function BookingContract() {
  const loaded = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [params] = useSearchParams();
  const [signature, setSignature] = useState<Signature | null>(null);
  const onValidationChange = useCallback((valid: boolean, value: Signature) => {
    setSignature(valid ? value : null);
  }, []);
  const booking = fetcher.data?.signed ? fetcher.data : loaded;
  const submitting = fetcher.state !== 'idle';
  const submit = () => {
    if (!signature || submitting) return;
    const form = new FormData();
    form.set('invite', params.get('invite') ?? '');
    form.set('revision', booking.revision);
    form.set('signature', signature.signature);
    form.set('initials', signature.initials);
    signature.sections.filter(section => section.isInitialed).forEach(section => form.append('initialed', section.id));
    void fetcher.submit(form, { method: 'post' });
  };

  if (booking.error) {
    return <main className="contract-container"><h1>Booking contract</h1><p role="alert">{booking.error}</p></main>;
  }

  return (
    <main className="contract-container">
      {booking.signed ? (
        <section>
          <h1>Contract signed</h1>
          <p>Your signature is on file for booking #{booking.bookingId}.</p>
          {booking.checkout ? <a className="btn-next" href={booking.checkout}>Continue to payment</a> :
            booking.mode === 'payment' && <p>This booking is unavailable for payment.</p>}
        </section>
      ) : (
        <>
          <p>Booking #{booking.bookingId}</p>
          <ContractSigning
            user={null}
            userProfile={{ name: booking.name }}
            sections={booking.sections}
            eventDateLabel={booking.eventDate}
            deliveryAddress={booking.deliveryAddress}
            total={booking.total}
            onContractComplete={submit}
            onValidationChange={onValidationChange}
          />
          {fetcher.data?.error && <p role="alert">{fetcher.data.error}</p>}
          <button type="button" className="btn-next" disabled={!signature || submitting} onClick={submit}>
            {submitting ? 'Saving signature…' : 'Sign contract'}
          </button>
        </>
      )}
    </main>
  );
}

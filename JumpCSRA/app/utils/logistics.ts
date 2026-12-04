export const logisticsPath = 'dashboardInformation/logistics';

export type Surface = {
  id: string;
  label: string;
  mode: 'flat' | 'perAnchor' | 'perItem';
  rate: number;
  enabled: boolean;
};

export type Logistics = {
  freeMiles: number;
  perMile: number;
  surfaces: Surface[];
};

export const defaultLogistics: Logistics = {
  freeMiles: 0,
  perMile: 6,
  surfaces: [
    { id: 'grass-stakes', label: 'Grass (stakes)', mode: 'flat', rate: 0, enabled: true },
    { id: 'grass-sandbags', label: 'Grass (sandbags)', mode: 'perItem', rate: 50, enabled: true },
    { id: 'concrete', label: 'Concrete/Pavement', mode: 'perItem', rate: 50, enabled: true },
    { id: 'indoor', label: 'Indoor', mode: 'perItem', rate: 50, enabled: true },
  ],
};

export function deliveryPrice(miles: number, settings: Logistics) {
  return Math.round(Math.max(0, miles - settings.freeMiles) * settings.perMile * 100) / 100;
}

type Rental = {
  id?: string | number;
  name?: string;
  quantity?: number;
  anchor?: number;
  isGiftCard?: boolean;
  isMembership?: boolean;
};

export function surfacePrice(surface: Surface | undefined, items: Rental[], catalog: Rental[]) {
  const rentals = items.filter(item => !item.isGiftCard && !item.isMembership && (item.quantity ?? 1) > 0);
  if (!surface || rentals.length === 0) return 0;
  if (surface.mode === 'flat') return surface.rate;

  const units = rentals.reduce((total, item) => {
    const quantity = item.quantity ?? 1;
    if (surface.mode === 'perItem') return total + quantity;
    const product = catalog.find(product => product.id != null && String(product.id) === String(item.id))
      ?? catalog.find(product => product.name === item.name);
    return total + quantity * Math.max(0, Number(product?.anchor ?? item.anchor) || 0);
  }, 0);
  return Math.round(units * surface.rate * 100) / 100;
}


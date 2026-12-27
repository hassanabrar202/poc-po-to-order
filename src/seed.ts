import type { Buyer, Item } from './types.ts';
// Invented data. No real company, person, part or price.
export interface TenantSeed { label: string; items: Item[]; buyers: Buyer[]; contract: [string, string, number][]; orders: { buyer: string; po: string; total: number }[] }
export const TENANTS: Record<string, TenantSeed> = {
  fasteners: {
    label: 'Fastener distributor',
    items: [
      { sku: 'HB-M8-40', description: 'Hex bolt M8 x 40 zinc plated', uom: 'EA', pack: 100, price: 0.2 },
      { sku: 'HB-M10-60', description: 'Hex bolt M10 x 60 zinc plated', uom: 'EA', pack: 50, price: 0.42 },
      { sku: 'NT-M8', description: 'Hex nut M8 zinc plated', uom: 'EA', pack: 200, price: 0.06 },
      { sku: 'NT-M10', description: 'Hex nut M10 zinc plated', uom: 'EA', pack: 100, price: 0.09 },
      { sku: 'WS-M8', description: 'Flat washer M8 zinc plated', uom: 'EA', pack: 500, price: 0.03 },
      { sku: 'CS-5-70', description: 'Countersunk wood screw 5 x 70', uom: 'EA', pack: 200, price: 0.08 },
      { sku: 'TR-M10-1M', description: 'Threaded rod M10 1 metre', uom: 'EA', pack: null, price: 2.4 },
      { sku: 'AN-SL-M10', description: 'Sleeve anchor M10 x 75', uom: 'EA', pack: 25, price: 0.95 },
    ],
    buyers: [{ id: 'oakline', name: 'Oakline Joinery' }, { id: 'marsh', name: 'Marsh Lane Builders' }],
    contract: [['oakline', 'HB-M8-40', 0.18], ['oakline', 'CS-5-70', 0.07], ['marsh', 'AN-SL-M10', 0.88]],
    orders: [{ buyer: 'oakline', po: 'OJ-2207', total: 214 }],
  },
  electrical: {
    label: 'Electrical wholesaler',
    items: [
      { sku: 'CB-25-TE', description: 'Twin and earth cable 2.5mm 100m', uom: 'RL', pack: null, price: 62 },
      { sku: 'CB-15-TE', description: 'Twin and earth cable 1.5mm 100m', uom: 'RL', pack: null, price: 41.5 },
      { sku: 'SK-2G-W', description: 'Double switched socket white', uom: 'EA', pack: 10, price: 3.1 },
      { sku: 'SW-1G-W', description: 'Single light switch white', uom: 'EA', pack: 10, price: 1.75 },
      { sku: 'BX-35-2G', description: 'Metal back box double 35mm', uom: 'EA', pack: 20, price: 0.98 },
      { sku: 'MC-B32', description: 'Circuit breaker 32A type B', uom: 'EA', pack: 12, price: 4.6 },
      { sku: 'LD-PNL-6', description: 'LED panel 600 x 600 4000K', uom: 'EA', pack: null, price: 18.5 },
    ],
    buyers: [{ id: 'fenwold', name: 'Fenwold Electrical Contractors' }, { id: 'castor', name: 'Castor Bau' }],
    contract: [['fenwold', 'SK-2G-W', 2.85], ['castor', 'LD-PNL-6', 17.25]],
    orders: [],
  },
};

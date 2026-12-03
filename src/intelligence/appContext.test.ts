import { describe, expect, it } from 'vitest';
import { appContextBlock, hasProductListings } from '../../supabase/functions/_shared/appContext';

const NOW = 1_800_000_000_000;

describe('live readings for the assistant', () => {
  it('gives the shop list with the counter’s own number', () => {
    const block = appContextBlock(
      {
        dealers: [
          {
            name: 'DG khan branch',
            distanceKm: 76.9,
            openNow: true,
            verified: false,
            phone: '923005555555',
            address: 'Dera Ghazi Khan',
          },
        ],
      },
      NOW,
    );

    expect(block).toContain('Shops in the app for this area:');
    expect(block).toContain('DG khan branch');
    expect(block).toContain('76.9 km');
    expect(block).toContain('phone 923005555555');
  });

  it('keeps a shop the app knows without coordinates', () => {
    const block = appContextBlock(
      { dealers: [{ name: 'Al-Madina Agriculture Store', distanceKm: null, openNow: null, verified: false }] },
      NOW,
    );

    expect(block).toContain('Al-Madina Agriculture Store');
    expect(block).toContain('no phone listed');
    expect(block).not.toContain('km');
  });

  it('renders a product listing with its shop, price and stock', () => {
    const block = appContextBlock(
      {
        products: [
          {
            name: 'Urea',
            brand: 'Sona',
            category: 'fertilizer',
            packSize: '50 kg',
            price: 4_500,
            currency: 'PKR',
            inStock: true,
            availableQty: 12,
            shop: 'DG khan branch',
            distanceKm: 76.9,
            phone: '923005555555',
          },
        ],
      },
      NOW,
    );

    expect(block).toContain('Product listings the shops near this farmer have sent');
    expect(block).toContain('Urea (Sona)');
    expect(block).toContain('PKR 4500');
    expect(block).toContain('in stock (12)');
    expect(block).toContain('shop phone 923005555555');
  });

  it('never turns an unquoted price into a number', () => {
    const block = appContextBlock(
      {
        products: [
          {
            name: 'Tilt 250 EC',
            brand: null,
            category: null,
            packSize: '250 ml',
            price: null,
            currency: null,
            inStock: null,
            availableQty: null,
            shop: 'Kissan Pesticides',
            distanceKm: 4.2,
          },
        ],
      },
      NOW,
    );

    expect(block).toContain('no price reported');
    expect(block).toContain('stock unknown');
  });

  it('recognises a stock question by the listings the client matched', () => {
    expect(hasProductListings({ products: [] })).toBe(false);
    expect(hasProductListings({})).toBe(false);
    expect(hasProductListings(null)).toBe(false);
    expect(hasProductListings({ products: [{ name: 'Urea', shop: 'DG khan branch' }] })).toBe(true);
  });
});

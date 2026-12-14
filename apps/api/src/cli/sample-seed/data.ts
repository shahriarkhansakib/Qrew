/** Fictional data for a test shop. Prices are in poisha (BDT minor units). */

export interface SampleProduct {
  readonly name: string;
  readonly skuPrefix: string;
  readonly category: string;
  readonly description: string;
  /** Option name to its values, each with the code used in the SKU. */
  readonly axes: readonly (readonly [string, readonly (readonly [string, string])[]])[];
  readonly priceMinor: number;
  readonly initialStock: number;
  readonly lowStockThreshold: number;
}

const BLACK_WHITE = [
  ['Black', 'BLK'],
  ['White', 'WHT'],
] as const;
const SIZES = [
  ['M', 'M'],
  ['L', 'L'],
  ['XL', 'XL'],
] as const;

export const SAMPLE_PRODUCTS: readonly SampleProduct[] = [
  {
    name: 'Classic Cotton T-Shirt',
    skuPrefix: 'TSH-CLS',
    category: 'Clothing',
    description: 'Round neck cotton t-shirt.',
    axes: [
      ['Color', BLACK_WHITE],
      ['Size', SIZES],
      [
        'GSM',
        [
          ['160', '160'],
          ['200', '200'],
        ],
      ],
    ],
    priceMinor: 45000,
    initialStock: 40,
    lowStockThreshold: 10,
  },
  {
    name: 'Everyday Panjabi',
    skuPrefix: 'PNJ-EVD',
    category: 'Clothing',
    description: 'Light cotton panjabi.',
    axes: [
      [
        'Color',
        [
          ['Navy', 'NVY'],
          ['Olive', 'OLV'],
        ],
      ],
      ['Size', SIZES],
    ],
    priceMinor: 165000,
    initialStock: 15,
    lowStockThreshold: 5,
  },
  {
    name: 'Wireless Earbuds',
    skuPrefix: 'EAR-WL',
    category: 'Electronics',
    description: 'Bluetooth earbuds with charging case.',
    axes: [['Color', BLACK_WHITE]],
    priceMinor: 185000,
    initialStock: 25,
    lowStockThreshold: 5,
  },
  {
    name: 'Power Bank',
    skuPrefix: 'PWB',
    category: 'Electronics',
    description: 'USB-C power bank.',
    axes: [
      [
        'Capacity',
        [
          ['10000 mAh', '10K'],
          ['20000 mAh', '20K'],
        ],
      ],
    ],
    priceMinor: 160000,
    initialStock: 20,
    lowStockThreshold: 5,
  },
  {
    name: 'Aloe Face Wash',
    skuPrefix: 'FCW-ALO',
    category: 'Beauty',
    description: 'Gentle daily face wash.',
    axes: [
      [
        'Size',
        [
          ['100 ml', '100'],
          ['200 ml', '200'],
        ],
      ],
    ],
    priceMinor: 32000,
    initialStock: 50,
    lowStockThreshold: 10,
  },
  {
    name: 'Nakshi Cushion Cover',
    skuPrefix: 'CSH-NKS',
    category: 'Home',
    description: 'Embroidered cushion cover.',
    axes: [
      [
        'Color',
        [
          ['Red', 'RED'],
          ['Indigo', 'IND'],
        ],
      ],
    ],
    priceMinor: 55000,
    initialStock: 4,
    lowStockThreshold: 6,
  },
  {
    name: 'Sundarban Honey',
    skuPrefix: 'HNY-SDB',
    category: 'Food',
    description: 'Raw honey in a glass jar.',
    axes: [
      [
        'Weight',
        [
          ['500 g', '500'],
          ['1 kg', '1KG'],
        ],
      ],
    ],
    priceMinor: 65000,
    initialStock: 30,
    lowStockThreshold: 8,
  },
  {
    name: 'Jute Tote Bag',
    skuPrefix: 'BAG-JUT',
    category: 'Other',
    description: 'Reusable jute bag.',
    axes: [
      [
        'Color',
        [
          ['Natural', 'NAT'],
          ['Black', 'BLK'],
        ],
      ],
    ],
    priceMinor: 28000,
    initialStock: 60,
    lowStockThreshold: 10,
  },
];

export interface SampleVariant {
  readonly sku: string;
  readonly options: Record<string, string>;
}

/** Every combination of the product's option values, with a readable SKU for each. */
export function sampleVariants(product: SampleProduct): SampleVariant[] {
  return product.axes.reduce<SampleVariant[]>(
    (variants, [name, values]) =>
      variants.flatMap((variant) =>
        values.map(([value, code]) => ({
          sku: `${variant.sku}-${code}`,
          options: { ...variant.options, [name]: value },
        })),
      ),
    [{ sku: product.skuPrefix, options: {} }],
  );
}

export interface SampleCustomer {
  readonly name: string;
  /** `010` is not assigned to any Bangladeshi operator, so no real person is called. */
  readonly phone: string;
  readonly district: string;
  readonly address: string;
}

export const SAMPLE_CUSTOMERS: readonly SampleCustomer[] = [
  ['Arif Hossain', 'Dhaka', 'House 12, Road 5, Sample Residential Area'],
  ['Nusrat Jahan', 'Chattogram', '45 Example Lane, Sample Bazar'],
  ['Tanvir Ahmed', 'Sylhet', '7 Demo Road, Test Para'],
  ['Farzana Akter', 'Rajshahi', 'Flat 3B, 22 Sample Sarani'],
  ['Mahmudul Hasan', 'Khulna', '101 Example Road'],
  ['Sharmin Sultana', 'Barishal', '18 Demo Goli, Sample Para'],
  ['Rakibul Islam', 'Rangpur', '9 Test Station Road'],
  ['Sadia Rahman', 'Mymensingh', '64 Example College Road'],
  ['Imran Kabir', 'Cumilla', '3 Sample Court Road'],
  ['Mitu Chowdhury', 'Gazipur', '27 Demo Industrial Area'],
].map(([name = '', district = '', address = ''], index) => ({
  name,
  district,
  address,
  phone: `+88010000000${String(index + 1).padStart(2, '0')}`,
}));

export interface SampleOrder {
  readonly customer: number;
  /** SKU and quantity. */
  readonly items: readonly (readonly [string, number])[];
  readonly status: 'pending' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled';
  readonly discountMinor?: number;
}

export const SAMPLE_ORDERS: readonly SampleOrder[] = [
  { customer: 0, items: [['TSH-CLS-BLK-M-160', 2]], status: 'delivered' },
  { customer: 1, items: [['PNJ-EVD-NVY-L', 1]], status: 'delivered', discountMinor: 10000 },
  {
    customer: 2,
    items: [
      ['EAR-WL-BLK', 1],
      ['PWB-10K', 1],
    ],
    status: 'shipped',
  },
  { customer: 3, items: [['FCW-ALO-100', 3]], status: 'shipped' },
  { customer: 4, items: [['CSH-NKS-RED', 2]], status: 'confirmed' },
  { customer: 5, items: [['HNY-SDB-1KG', 2]], status: 'confirmed' },
  { customer: 6, items: [['BAG-JUT-NAT', 4]], status: 'pending' },
  { customer: 7, items: [['TSH-CLS-WHT-L-200', 3]], status: 'pending' },
  { customer: 8, items: [['PWB-20K', 1]], status: 'cancelled' },
  { customer: 9, items: [['PNJ-EVD-OLV-XL', 1]], status: 'pending' },
];

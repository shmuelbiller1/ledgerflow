/**
 * The hard one: four companies, seven places, five departments, and 130-odd old accounts in the shorthand of three bookkeepers.
 * The key is made together with the file, so every figure per company, place and department is known to the unit.
 */
import { oldFile, type OldRow, type SetupCase, type PlanView } from './setupCheck';

const SITES = {
  Seacliff: { company: 'Harrow Hotels', short: ['SCF', 'Seacliff', 'S/cliff'], depts: ['Rooms', 'Bar', 'Maintenance', 'Admin'] },
  'Marram House': { company: 'Harrow Hotels', short: ['MRM', 'Marram Hse', 'Dunes'], depts: ['Rooms', 'Bar', 'Maintenance', 'Admin'] },
  'The Anchor': { company: 'Harrow Kitchens', short: ['ANC', 'Anchor', 'The Anchor'], depts: ['Food', 'Bar', 'Admin'] },
  Pilchards: { company: 'Harrow Kitchens', short: ['PIL', 'Pilchards', 'Pilch.'], depts: ['Food', 'Bar', 'Admin'] },
  'Laundry Works': { company: 'Harrow Laundry', short: ['LDW', 'Laundry Wks', 'L/Works'], depts: ['Maintenance', 'Admin'] },
} as const;
const DEPT = { Rooms: ['RMS', 'rooms', 'Rms'], Food: ['FD', 'food', 'kitchen'], Bar: ['BAR', 'bar', 'Bar'], Maintenance: ['MNT', 'maint.', 'Maintnce'], Admin: ['ADM', 'admin', 'office'] } as const;
interface Known extends OldRow { company?: string; site?: string; dept?: string }

export function groupRows(): Known[] {
  const rows: Known[] = [];
  let seed = 7;
  const amount = () => (seed = (seed * 48271) % 2147483647) % 90000 + 1000;
  const style = [(what: string, site: string, dept: string) => `${what.toUpperCase()}-${site}-${dept}`, (what: string, site: string, dept: string) => `${what} ${site} ${dept}`, (what: string, site: string, dept: string) => `${site} - ${what} (${dept})`];
  Object.entries(SITES).forEach(([site, { company, short, depts }], s) => depts.forEach((dept, d) => {
    const add = (type: OldRow['type'], what: string, k: number) => { const i = (s + d + k) % 3; rows.push({ name: style[i](what, short[i], DEPT[dept][i]), type, amount: amount(), company, site, dept }); };
    if (dept === 'Rooms' || dept === 'Food' || dept === 'Bar') add('revenue', 'Sales', 0);
    if (dept === 'Food' || dept === 'Bar') add('expense', 'Purchases', 1);
    add('expense', 'Wages', 2);
    add('expense', 'Nat. insurance', 0);
    if (dept !== 'Admin') add('expense', 'Supplies', 1);
    if (dept === 'Maintenance') add('expense', 'Repairs', 2);
    if (dept === 'Admin') { add('expense', 'Electric', 0); add('expense', 'Rent to Estates', 1); add('expense', 'Phone', 2); }
  }));
  const more: Known[] = [
    { name: 'Laundry sales outside customers', type: 'revenue', amount: 48210, company: 'Harrow Laundry', site: 'Laundry Works' },
    { name: 'Laundry sales to hotels', type: 'revenue', amount: 61500, company: 'Harrow Laundry', site: 'Laundry Works' },
    { name: 'ESTATES rent received group', type: 'revenue', amount: 212000, company: 'Harrow Estates' },
    { name: 'ESTATES rent received flat above Pilchards', type: 'revenue', amount: 9600, company: 'Harrow Estates' },
    { name: 'ESTATES mortgage interest', type: 'expense', amount: 38750, company: 'Harrow Estates' },
    { name: 'Relief staff agency', type: 'expense', amount: 17333 },
    { name: 'Group audit fee', type: 'expense', amount: 21500 },
    { name: 'Suspense - ask Joan', type: 'expense', amount: 1287 },
    { name: 'Bank HOTELS 0091', type: 'asset', amount: 88120, company: 'Harrow Hotels' }, { name: 'Bank KITCHENS 0107', type: 'asset', amount: 30555, company: 'Harrow Kitchens' },
    { name: 'Bank LAUNDRY 0115', type: 'asset', amount: 12040, company: 'Harrow Laundry' }, { name: 'Bank ESTATES 0123', type: 'asset', amount: 64300, company: 'Harrow Estates' },
    { name: 'ESTATES land & buildings', type: 'asset', amount: 2400000, company: 'Harrow Estates' }, { name: 'ESTATES mortgage', type: 'liability', amount: 910000, company: 'Harrow Estates' },
    { name: 'Hotels owes Laundry', type: 'liability', amount: 15400, company: 'Harrow Hotels' }, { name: 'Laundry due from Hotels', type: 'asset', amount: 15400, company: 'Harrow Laundry' },
    { name: 'Advance deposits rooms', type: 'liability', amount: 33890, company: 'Harrow Hotels', dept: 'Rooms' }, { name: 'Tips held for staff', type: 'liability', amount: 2210 }, { name: 'VAT', type: 'liability', amount: 41870 },
    { name: 'Directors loan J Harrow', type: 'liability', amount: 75000 },
  ];
  return [...rows, ...more];
}

export function groupCase(): SetupCase {
  const rows = groupRows();
  const net = (pick: (r: Known) => boolean) => rows.filter(r => (r.type === 'revenue' || r.type === 'expense') && pick(r)).reduce((sum, r) => sum + (r.type === 'revenue' ? r.amount : -r.amount), 0);
  const figure = (name: string, pick: (r: Known) => boolean) => (v: PlanView) => v.result(name) === net(pick);
  /** A plan may put a place's costs on the company through the place alone, so companies are judged on the rows that name them. */
  const onCompany = (company: string) => (v: PlanView) => rows.filter(r => r.company === company).every(r => v.carries(r.name, company));
  return {
    id: 'group', tests: `${rows.length} old accounts in three bookkeepers' shorthand; companies, places and departments crossing; a restaurant of one company inside a hotel of another`,
    story: `Harrow family group in Cornwall. Harrow Hotels Ltd runs two hotels, Seacliff and Marram House (it was the Dunes Hotel until 2024). Harrow Kitchens Ltd runs two restaurants, The Anchor, which is inside the Seacliff building but has nothing to do with the hotel's books, and Pilchards. Harrow Laundry Ltd is one place, Laundry Works; it washes for the hotels and for outside customers. Harrow Estates Ltd owns all the buildings and the others pay it rent. Every hotel, restaurant and the laundry has departments: Rooms, Food, Bar, Maintenance, Admin, not all everywhere. Head housekeeper, chef and bar manager each get their own figures: one department across the group, and each place by department. We need every company's own accounts and the group as a whole, without counting what we charge each other. Three bookkeepers named the accounts over the years, sorry. All four companies are owned by June Harrow (70%) and Peter Harrow (30%). Pounds. Year end 31 December.`,
    old: rows.map(({ name, type, amount }) => ({ name, type, amount })),
    files: [oldFile('all-accounts.csv', rows, 'GBP'), { name: 'cost-centres.txt', text: 'SCF = Seacliff\nMRM = Marram House (old name Dunes)\nANC = The Anchor\nPIL = Pilchards\nLDW = Laundry Works\nRMS rooms, FD food (kitchen), BAR bar, MNT maintenance, ADM admin / office' }],
    checks: {
      'four companies on one label, balancing': v => v.together('Harrow Hotels', 'Harrow Kitchens', 'Harrow Laundry', 'Harrow Estates') && v.role('Harrow Estates') === 'self-balancing',
      'five places on one label': v => v.together('Seacliff', 'Marram House', 'The Anchor', 'Pilchards', 'Laundry Works'),
      'five departments on one label': v => v.together('Rooms', 'Food', 'Bar', 'Maintenance', 'Admin'),
      'the three cross': v => v.apart('Seacliff', 'Bar') && v.apart('Seacliff', 'Harrow Hotels') && v.apart('Bar', 'Harrow Hotels'),
      'The Anchor is not inside the hotel': v => !v.inside('The Anchor', 'Seacliff'),
      'Dunes is Marram House': v => v.find('Dunes')?.value.code !== undefined && v.find('Dunes')?.value.code === v.find('Marram House')?.value.code,
      ...Object.fromEntries(Object.keys(SITES).map(site => [`result of ${site}, to the pound`, figure(site, r => r.site === site)])),
      ...Object.fromEntries((['Rooms', 'Food', 'Bar', 'Maintenance', 'Admin'] as const).map(dept => [`result of ${dept} over the group, to the pound`, figure(dept, r => r.dept === dept)])),
      ...Object.fromEntries(['Harrow Hotels', 'Harrow Kitchens', 'Harrow Laundry', 'Harrow Estates'].map(c => [`every old account of ${c} is on it`, onCompany(c)])),
      'what is not known is left open': v => ['Relief staff agency', 'Group audit fee', 'Suspense - ask Joan'].every(r => v.open(r, 'Seacliff')),
      'all wages in one account': v => v.merged(...rows.filter(r => /wages/i.test(r.name)).map(r => r.name)),
      'all electricity in one account': v => v.merged(...rows.filter(r => /electric/i.test(r.name)).map(r => r.name)),
      'sales inside the group apart from outside sales': v => v.kept('Laundry sales outside customers', 'Laundry sales to hotels'),
      'rent inside the group apart from the flat': v => v.kept('ESTATES rent received group', 'ESTATES rent received flat above Pilchards'),
      'a short chart': v => v.plan.accounts.length <= 60,
      'the owners of all four': v => ['Hotels', 'Kitchens', 'Laundry', 'Estates'].every(c => v.owner(new RegExp(c), /June/, 70) && v.owner(new RegExp(c), /Peter/, 30)),
      'asks about the suspense account': v => v.asks(/suspense|joan/i),
    },
  };
}

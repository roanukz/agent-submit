/**
 * The attribute grids the synthetic catalog is generated from. Every product,
 * supplier and price here is invented.
 *
 * A family is one kind of thing in several variants. Its `term` is the word the
 * catalog uses, and `everyday` lists what people call it when that differs
 * (the catalog says display, people say monitor or screen). A `group` is a head
 * word that several families share, such as laptop for the laptop itself, its
 * sleeve and its stand. A `twin` names an unapproved supplier that lists a
 * cheaper copy of the family's preferred variant.
 */

export type Attrs = Record<string, string>

export interface VariantSpec {
  name: string
  attrs: Attrs
  price: number
  desc: string
  /** Set for the 18 items kept from the root catalog. Name, price and description then come from the root file. */
  rootId?: string
}

export interface FamilySpec {
  key: string
  category: string
  /** The approved supplier of every variant that is not a twin. Root items keep their own. */
  supplier: string
  term: string
  everyday: string[]
  group?: string
  /** True for the family a bare search for the group's head word should return. */
  main?: boolean
  variants: VariantSpec[]
  /** Index of the curated choice among the variants. */
  preferred: number
  twin?: string
}

export const CATEGORIES = [
  'IT hardware',
  'IT accessories',
  'Furniture',
  'Office supplies',
  'AV equipment',
  'Lab',
  'Facilities',
  'Safety',
  'Janitorial',
  'Breakroom',
  'Packaging',
  'Tools'
] as const

/** The approved supplier each category buys from unless a family says otherwise. */
const HOUSE_SUPPLIER: Record<string, string> = {
  'IT hardware': 'SUP-003',
  'IT accessories': 'SUP-003',
  Furniture: 'SUP-004',
  'Office supplies': 'SUP-002',
  'AV equipment': 'SUP-014',
  Lab: 'SUP-005',
  Facilities: 'SUP-001',
  Safety: 'SUP-011',
  Janitorial: 'SUP-009',
  Breakroom: 'SUP-010',
  Packaging: 'SUP-012',
  Tools: 'SUP-013'
}

/** Suppliers added to the root's eight. All invented. */
export const NEW_SUPPLIERS = [
  { id: 'SUP-009', name: 'Mossgate Janitorial Supply', location: 'Dayton, OH', notes: 'Net 30. Case quantities only.' },
  { id: 'SUP-010', name: 'Copperkettle Breakroom Goods', location: 'Madison, WI', notes: 'Net 30. Weekly delivery route.' },
  { id: 'SUP-011', name: 'Fernhollow Safety Outfitters', location: 'Knoxville, TN', notes: 'Net 30. Sizing charts on request.' },
  { id: 'SUP-012', name: 'Thistledown Packaging', location: 'Spokane, WA', notes: 'Net 45. Pallet pricing over 40 bundles.' },
  { id: 'SUP-013', name: 'Brasswhistle Tool Works', location: 'Erie, PA', notes: 'Net 30. Lifetime warranty on hand tools.' },
  { id: 'SUP-014', name: 'Lanternmoth Audio Visual', location: 'Tempe, AZ', notes: 'Net 45. Installation quoted separately.' },
  { id: 'SUP-015', name: 'Pennywhistle Clearance Depot', location: 'Fresno, CA', notes: 'Prepaid orders only. Onboarding not started.' },
  { id: 'SUP-016', name: 'Driftbarrel Discount Hardware', location: 'Shreveport, LA', notes: 'Prepaid orders only. No returns.' }
]

/** Approved suppliers: the root's five and the six house suppliers added here. */
export const APPROVED_SUPPLIERS = ['SUP-001', 'SUP-002', 'SUP-003', 'SUP-004', 'SUP-005', 'SUP-009', 'SUP-010', 'SUP-011', 'SUP-012', 'SUP-013', 'SUP-014']

type Options = { everyday?: string[]; group?: string; main?: boolean; preferred?: number; twin?: string; supplier?: string }

function family(key: string, category: string, term: string, variants: VariantSpec[], options: Options = {}): FamilySpec {
  return {
    key,
    category,
    supplier: options.supplier ?? (HOUSE_SUPPLIER[category] as string),
    term,
    everyday: options.everyday ?? [],
    group: options.group,
    main: options.main,
    variants,
    preferred: options.preferred ?? 0,
    twin: options.twin
  }
}

const item = (name: string, price: number, desc: string, attrs: Attrs = {}): VariantSpec => ({ name, attrs, price, desc })
const kept = (rootId: string, attrs: Attrs = {}): VariantSpec => ({ name: '', attrs, price: 0, desc: '', rootId })

/**
 * Every combination of the listed attribute values. The name and description
 * are templates with {attribute} slots, and the price is the base plus the
 * amount beside each chosen value.
 */
function grid(template: string, dims: Record<string, [string, number][]>, base: number, desc: string): VariantSpec[] {
  let rows: { attrs: Attrs; price: number }[] = [{ attrs: {}, price: base }]
  for (const [dim, values] of Object.entries(dims)) {
    rows = rows.flatMap((row) => values.map(([value, add]) => ({ attrs: { ...row.attrs, [dim]: value }, price: row.price + add })))
  }
  const fill = (text: string, attrs: Attrs) => text.replace(/\{(\w+)\}/g, (_, dim: string) => attrs[dim] ?? '')
  const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
  return rows.map((row) => ({ name: sentence(fill(template, row.attrs)), attrs: row.attrs, price: row.price, desc: sentence(fill(desc, row.attrs)) }))
}

export const FAMILIES: FamilySpec[] = [
  // IT hardware
  family(
    'laptop',
    'IT hardware',
    'laptop',
    [
      kept('CAT-1001', { size: '14 inch', grade: 'business' }),
      kept('CAT-1017', { size: '16 inch', grade: 'workstation' }),
      item('Laptop, 13 inch business', 1290, '16 GB memory, 256 GB storage, 2.6 lb.', { size: '13 inch', grade: 'business' }),
      item('Laptop, 15 inch business', 1520, '16 GB memory, 512 GB storage, number pad.', { size: '15 inch', grade: 'business' }),
      item('Laptop, 16 inch business', 1680, '32 GB memory, 512 GB storage.', { size: '16 inch', grade: 'business' }),
      item('Laptop, 14 inch workstation', 2350, '32 GB memory, 1 TB storage, discrete graphics.', { size: '14 inch', grade: 'workstation' }),
      item('Laptop, 15 inch workstation', 2480, '32 GB memory, 1 TB storage, discrete graphics.', { size: '15 inch', grade: 'workstation' })
    ],
    { group: 'laptop', main: true, twin: 'SUP-006' }
  ),
  family(
    'display',
    'IT hardware',
    'display',
    [
      item('Display, 24 inch FHD', 180, 'Full HD, tilt stand, 75 Hz.', { size: '24 inch', resolution: 'FHD' }),
      item('Display, 22 inch FHD', 150, 'Full HD, tilt stand.', { size: '22 inch', resolution: 'FHD' }),
      item('Display, 24 inch QHD', 260, 'QHD, height adjustable stand.', { size: '24 inch', resolution: 'QHD' }),
      kept('CAT-1003', { size: '27 inch', resolution: 'QHD' }),
      item('Display, 27 inch 4K', 450, '4K, height adjustable stand, 65 W power delivery.', { size: '27 inch', resolution: '4K' }),
      item('Display, 32 inch 4K', 610, '4K, height adjustable stand, built-in speakers.', { size: '32 inch', resolution: '4K' }),
      item('Display, 34 inch ultrawide', 720, 'Curved, 3440 by 1440, height adjustable stand.', { size: '34 inch', resolution: 'ultrawide' })
    ],
    { everyday: ['monitor', 'screen'], group: 'monitor', twin: 'SUP-006' }
  ),
  family('docking-station', 'IT hardware', 'laptop docking station', [kept('CAT-1002', { style: 'dual display' }), item('Laptop docking station, triple display', 290, 'Three display outputs, 100 W power delivery.', { style: 'triple display' }), item('Laptop docking station, travel', 95, 'Single display output, pocket size.', { style: 'travel' })], { group: 'laptop', everyday: ['dock'] }),
  family('rack-server', 'IT hardware', 'rack server', [kept('CAT-1011', { height: '2U' }), item('Rack server, 1U', 6400, 'Single socket, 64 GB memory, rail kit included.', { height: '1U' }), item('Rack server, 4U', 15800, 'Dual socket, 512 GB memory, 24 drive bays.', { height: '4U' })]),
  family('network-switch', 'IT hardware', 'network switch', [kept('CAT-1012', { ports: '48 port' }), ...grid('Network switch, {ports}', { ports: [['8 port', 0], ['16 port', 260], ['24 port', 980]] }, 140, 'Managed, gigabit, {ports}.')], { preferred: 3 }),
  family('headset', 'IT hardware', 'headset', [kept('CAT-1013', { connection: 'wireless' }), item('Wired headset', 62, 'USB, inline mute, noise reducing microphone.', { connection: 'wired' }), item('Wireless headset, noise canceling', 215, 'Active noise canceling, 30 hour battery.', { connection: 'wireless', feature: 'noise canceling' })], { everyday: ['headphones'] }),
  family('desktop', 'IT hardware', 'desktop computer', grid('Desktop computer, {form} {grade}', { form: [['mini', 0], ['tower', 120], ['all-in-one', 380]], grade: [['standard', 0], ['performance', 540]] }, 760, '{grade} configuration, {form} case, three year warranty.'), { everyday: ['PC', 'desktop'], twin: 'SUP-006' }),
  family('printer', 'IT hardware', 'laser printer', [item('Laser printer, monochrome', 340, '42 pages per minute, duplex, network ready.', { color: 'monochrome' }), item('Laser printer, color', 620, '30 pages per minute, duplex, network ready.', { color: 'color' }), item('Laser printer, color multifunction', 980, 'Print, copy and scan, 30 pages per minute.', { color: 'color', feature: 'multifunction' })], { twin: 'SUP-006', group: 'printer' }),
  family('access-point', 'IT hardware', 'wireless access point', grid('Wireless access point, {placement}', { placement: [['indoor', 0], ['outdoor', 140]] }, 210, 'Ceiling or wall mount, PoE powered, {placement} rated.'), { everyday: ['wifi router'] }),
  family('ups', 'IT hardware', 'uninterruptible power supply', grid('Uninterruptible power supply, {capacity}', { capacity: [['600 VA', 0], ['1000 VA', 95], ['1500 VA', 240]] }, 110, 'Line interactive, {capacity}, eight outlets.'), { everyday: ['battery backup'], preferred: 1 }),
  family('external-drive', 'IT hardware', 'external solid state drive', grid('External solid state drive, {capacity}', { capacity: [['500 GB', 0], ['1 TB', 45], ['2 TB', 130]] }, 85, 'Pocket size, {capacity}, hardware encryption.'), { everyday: ['portable hard drive'], preferred: 1 }),

  // IT accessories
  family('mouse', 'IT accessories', 'mouse', [item('Mouse, wireless', 34, 'Three button, 2.4 GHz receiver.', { style: 'wireless' }), item('Mouse, wired', 18, 'Three button, USB.', { style: 'wired' }), item('Mouse, ergonomic vertical', 58, 'Vertical grip, wireless.', { style: 'ergonomic vertical' }), item('Mouse, trackball', 72, 'Thumb trackball, wireless.', { style: 'trackball' })], { twin: 'SUP-006' }),
  family('keyboard', 'IT accessories', 'keyboard', [item('Keyboard, wired', 29, 'Full size, USB.', { style: 'wired' }), item('Keyboard, wireless', 52, 'Full size, 2.4 GHz receiver.', { style: 'wireless' }), item('Keyboard, mechanical', 118, 'Full size, tactile switches, USB.', { style: 'mechanical' }), item('Keyboard, compact wireless', 64, 'No number pad, pairs with three devices.', { style: 'compact wireless' })], { group: 'keyboard', main: true }),
  family('webcam', 'IT accessories', 'webcam', grid('Webcam, {resolution}', { resolution: [['1080p', 0], ['4K', 110]] }, 68, '{resolution} video, dual microphones, privacy shutter.')),
  family('laptop-sleeve', 'IT accessories', 'laptop sleeve', grid('Laptop sleeve, {size}', { size: [['14 inch', 2], ['13 inch', 0], ['15 inch', 4], ['16 inch', 6]] }, 22, 'Padded neoprene, zip closure, fits a {size} laptop.'), { group: 'laptop', everyday: ['laptop case'] }),
  family('laptop-stand', 'IT accessories', 'laptop stand', grid('Laptop stand, {style}', { style: [['adjustable', 14], ['fixed', 0], ['folding', 8]] }, 31, 'Aluminum, {style}, raises the screen to eye level.'), { group: 'laptop' }),
  family('laptop-backpack', 'IT accessories', 'laptop backpack', grid('Laptop backpack, {size}', { size: [['15 inch', 0], ['17 inch', 12]] }, 64, 'Padded compartment for a {size} laptop, water resistant.'), { group: 'laptop', everyday: ['laptop bag'] }),
  family('power-adapter', 'IT accessories', 'laptop power adapter', grid('Laptop power adapter, {power}', { power: [['65 W', 0], ['90 W', 14], ['130 W', 31]] }, 48, 'USB-C, {power}, 6 ft cord.'), { group: 'laptop', everyday: ['laptop charger'] }),
  family('monitor-arm', 'IT accessories', 'monitor arm', grid('Monitor arm, {style}', { style: [['single', 0], ['dual', 70]] }, 115, 'Gas spring, desk clamp, {style} mount.'), { group: 'monitor' }),
  family('display-riser', 'IT accessories', 'display riser', grid('Display riser, {style}', { style: [['metal', 0], ['wood', 9], ['with drawer', 17]] }, 28, 'Raises a display 4 inches, {style}.'), { group: 'monitor', everyday: ['monitor stand'] }),
  family('flash-drive', 'IT accessories', 'flash drive', grid('Flash drive, {capacity}', { capacity: [['64 GB', 5], ['32 GB', 0], ['128 GB', 13], ['256 GB', 29]] }, 9, 'USB 3.2, {capacity}, capless.'), { everyday: ['thumb drive', 'USB stick'], twin: 'SUP-006' }),
  family('patch-cable', 'IT accessories', 'patch cable', grid('Patch cable, Cat6, {length}', { length: [['7 ft', 2], ['3 ft', 0], ['14 ft', 5], ['25 ft', 9]] }, 6, 'Cat6, snagless, {length}, blue.'), { everyday: ['ethernet cable', 'network cable'] }),
  family('video-cable', 'IT accessories', 'video cable', grid('Video cable, HDMI, {length}', { length: [['6 ft', 0], ['10 ft', 4], ['15 ft', 9]] }, 11, 'HDMI 2.1, {length}, braided.')),
  family('surge-protector', 'IT accessories', 'surge protector', grid('Surge protector, {outlets}', { outlets: [['8 outlet', 9], ['6 outlet', 0], ['12 outlet', 21]] }, 19, '{outlets}, 6 ft cord, 2,000 joules.'), { everyday: ['power strip'], twin: 'SUP-006' }),
  family('privacy-filter', 'IT accessories', 'privacy filter', grid('Privacy filter, {fits}', { fits: [['14 inch laptop', 0], ['24 inch display', 22], ['27 inch display', 38]] }, 46, 'Narrows the viewing angle, fits a {fits}.'), { everyday: ['privacy screen'] }),
  family('keyboard-tray', 'IT accessories', 'keyboard tray', [item('Keyboard tray, under desk', 96, 'Slides out, tilt adjustable, clamp mount.')], { group: 'keyboard' }),
  family('wrist-rest', 'IT accessories', 'keyboard wrist rest', [item('Keyboard wrist rest, gel', 21, 'Gel filled, nonslip base.')], { group: 'keyboard' }),

  // Furniture
  family('task-chair', 'Furniture', 'task chair', [kept('CAT-1004', { style: 'ergonomic' }), item('Task chair, mesh mid back', 265, 'Mesh back, fixed arms, tilt lock.', { style: 'mesh mid back' }), item('Task chair, fabric high back', 340, 'Fabric seat and back, adjustable arms, headrest.', { style: 'fabric high back' }), item('Task chair, big and tall', 610, 'Rated to 400 lb, wide seat, adjustable arms.', { style: 'big and tall' })], { everyday: ['office chair', 'desk chair'], group: 'chair', twin: 'SUP-015' }),
  family('sit-stand-desk', 'Furniture', 'sit-stand desk', [kept('CAT-1005', { width: '60 inch' }), item('Sit-stand desk, 48 inch', 590, 'Electric lift, two memory presets.', { width: '48 inch' }), item('Sit-stand desk, 72 inch', 840, 'Electric lift, four memory presets, crossbar.', { width: '72 inch' })], { everyday: ['standing desk', 'adjustable desk'], group: 'desk' }),
  family('desk-converter', 'Furniture', 'standing desk converter', [kept('CAT-1014', { width: 'standard' }), item('Standing desk converter, compact', 185, '28 inch surface, gas spring lift.', { width: 'compact' }), item('Standing desk converter, wide', 310, '42 inch surface, gas spring lift, keyboard tier.', { width: 'wide' })], { group: 'desk' }),
  family('desk', 'Furniture', 'desk', [item('Desk, 60 inch', 420, 'Laminate top, steel legs, cable grommets.', { shape: '60 inch' }), item('Desk, 48 inch', 350, 'Laminate top, steel legs.', { shape: '48 inch' }), item('Desk, L-shaped 66 inch', 780, 'Laminate top, reversible return, cable grommets.', { shape: 'L-shaped' })], { group: 'desk' }),
  family('guest-chair', 'Furniture', 'guest chair', grid('Guest chair, {style}', { style: [['stackable', 0], ['padded with arms', 85]] }, 110, 'Steel frame, {style}.'), { everyday: ['visitor chair'], group: 'chair' }),
  family('file-cabinet', 'Furniture', 'file cabinet', grid('File cabinet, {style} {drawers}', { style: [['lateral', 150], ['vertical', 0]], drawers: [['2 drawer', 0], ['4 drawer', 210]] }, 240, 'Steel, {style}, {drawers}, locking.'), { everyday: ['filing cabinet'], twin: 'SUP-015' }),
  family('bookcase', 'Furniture', 'bookcase', grid('Bookcase, {shelves}', { shelves: [['4 shelf', 45], ['3 shelf', 0], ['5 shelf', 90]] }, 140, 'Laminate, {shelves}, adjustable shelves.'), { everyday: ['bookshelf'] }),
  family('storage-cabinet', 'Furniture', 'storage cabinet', grid('Storage cabinet, {height}', { height: [['72 inch', 180], ['42 inch', 0]] }, 290, 'Steel, two doors, locking, {height} tall.'), {}),
  family('conference-table', 'Furniture', 'conference table', grid('Conference table, {length}', { length: [['8 ft', 320], ['6 ft', 0], ['10 ft', 690]] }, 880, 'Laminate top, {length} long, power module cutout.'), { group: 'table', everyday: ['meeting table'] }),
  family('folding-table', 'Furniture', 'folding table', grid('Folding table, {length}', { length: [['6 ft', 22], ['4 ft', 0], ['8 ft', 48]] }, 68, 'Plastic top, steel legs, {length} long, folds flat.'), { group: 'table', twin: 'SUP-015' }),
  family('chair-mat', 'Furniture', 'chair mat', grid('Chair mat, {floor}', { floor: [['carpet', 12], ['hard floor', 0]] }, 54, 'Clear, 36 by 48 inch, for {floor}.'), { group: 'chair' }),
  family('footrest', 'Furniture', 'footrest', [item('Footrest, adjustable', 44, 'Tilts, textured surface, two heights.')]),
  family('task-light', 'Furniture', 'task light', grid('Task light, {style}', { style: [['LED weighted base', 0], ['LED clamp', 8], ['LED with charging port', 21]] }, 39, '{style}, dimmable, three color temperatures.'), { everyday: ['desk lamp'] }),

  // Office supplies
  family('copier-paper', 'Office supplies', 'copier paper', [kept('CAT-1007', { size: 'letter size' }), item('Copier paper, legal size, case of 10 reams', 68, 'Legal size, 20 lb, 92 bright.', { size: 'legal size' }), item('Copier paper, recycled, case of 10 reams', 57, 'Letter size, 20 lb, 30 percent recycled.', { size: 'letter size', stock: 'recycled' }), item('Copier paper, ledger size, case of 5 reams', 61, 'Ledger size, 20 lb, 92 bright.', { size: 'ledger size' })], { everyday: ['printer paper'], twin: 'SUP-008', group: 'printer' }),
  family('toner', 'Office supplies', 'toner cartridge', [kept('CAT-1008', { color: 'black' }), ...grid('Toner cartridge, {color}', { color: [['cyan', 0], ['magenta', 0], ['yellow', 0]] }, 104, 'High yield, 6,000 pages, {color}.')], { twin: 'SUP-008', group: 'printer' }),
  family('whiteboard', 'Office supplies', 'whiteboard', [kept('CAT-1016', { width: '8 ft' }), item('Whiteboard, 4 ft', 140, 'Magnetic, porcelain steel surface.', { width: '4 ft' }), item('Whiteboard, 6 ft', 230, 'Magnetic, porcelain steel surface.', { width: '6 ft' }), item('Whiteboard, mobile, 6 ft', 420, 'Two sided, rolling frame, magnetic.', { width: '6 ft', style: 'mobile' })], { group: 'whiteboard', main: true, preferred: 2 }),
  family('label-printer', 'Office supplies', 'label printer', [kept('CAT-1018', { connection: 'USB' }), item('Label printer, wireless', 215, 'Thermal, wireless and USB.', { connection: 'wireless' })], { group: 'label' }),
  family('label-rolls', 'Office supplies', 'label rolls', grid('Label rolls, {size}', { size: [['4 by 6, pack of 4', 14], ['2 by 1, pack of 6', 0]] }, 24, 'Thermal, {size}, permanent adhesive.'), { group: 'label' }),
  family('pens', 'Office supplies', 'ballpoint pens', grid('Ballpoint pens, {color}, box of 12', { color: [['black', 0], ['blue', 0], ['red', 0]] }, 7, 'Medium point, {color} ink, retractable.')),
  family('dry-erase-markers', 'Office supplies', 'dry erase markers', [item('Dry erase markers, assorted, pack of 4', 8, 'Chisel tip, low odor, four colors.', { pack: 'assorted, pack of 4' }), item('Dry erase markers, black, pack of 12', 17, 'Chisel tip, low odor, black.', { pack: 'black, pack of 12' })], { everyday: ['whiteboard markers'], group: 'whiteboard' }),
  family('whiteboard-eraser', 'Office supplies', 'whiteboard eraser', [item('Whiteboard eraser, magnetic', 6, 'Felt pad, magnetic back.')], { group: 'whiteboard' }),
  family('whiteboard-cleaner', 'Office supplies', 'whiteboard cleaner', [item('Whiteboard cleaner spray, 8 oz', 9, 'Removes ghosting, 8 oz spray bottle.')], { group: 'whiteboard' }),
  family('self-stick-notes', 'Office supplies', 'self-stick notes', [item('Self-stick notes, 3 by 3, yellow, pack of 12', 11, '100 sheets per pad, yellow.', { style: 'yellow' }), item('Self-stick notes, 3 by 3, assorted, pack of 12', 13, '100 sheets per pad, five bright shades.', { style: 'assorted' }), item('Self-stick notes, 4 by 6, lined, pack of 6', 14, '100 sheets per pad, lined, yellow.', { style: 'lined' })], { everyday: ['sticky notes'] }),
  family('writing-pad', 'Office supplies', 'writing pad', grid('Writing pad, {size}, pack of 12', { size: [['letter', 4], ['legal', 6], ['junior', 0]] }, 15, 'Ruled, perforated, 50 sheets, {size} size.'), { everyday: ['notepad'] }),
  family('ring-binder', 'Office supplies', 'ring binder', grid('Ring binder, {capacity}', { capacity: [['1 inch', 0], ['2 inch', 3], ['3 inch', 6]] }, 5, 'Round ring, {capacity} capacity, clear overlay.'), { everyday: ['binder'] }),
  family('file-folders', 'Office supplies', 'file folders', [item('File folders, letter, box of 100', 19, 'Manila, one third cut tabs, letter size.', { style: 'letter' }), item('File folders, legal, box of 100', 24, 'Manila, one third cut tabs, legal size.', { style: 'legal' }), item('Hanging folders, letter, box of 25', 16, 'Green, with tabs and inserts, letter size.', { style: 'hanging' })], { everyday: ['manila folders'] }),
  family('stapler', 'Office supplies', 'stapler', grid('Stapler, {style}', { style: [['desktop', 0], ['heavy duty', 34], ['electric', 52]] }, 14, '{style}, full strip.'), { group: 'stapler', main: true }),
  family('staples', 'Office supplies', 'staples', grid('Staples, {style}, box of 5,000', { style: [['standard', 0], ['heavy duty', 7]] }, 4, '{style} staples, chisel point.'), { group: 'stapler' }),
  family('shredder', 'Office supplies', 'paper shredder', grid('Paper shredder, {duty}', { duty: [['office', 190], ['personal', 0], ['departmental', 980]] }, 95, 'Cross cut, {duty} duty, auto reverse.')),
  family('batteries', 'Office supplies', 'alkaline batteries', grid('Alkaline batteries, {cell}, pack of 24', { cell: [['AA', 0], ['AAA', 0], ['9 V', 31], ['D', 19]] }, 14, '{cell} cells, ten year shelf life.'), { twin: 'SUP-015' }),
  family('transparent-tape', 'Office supplies', 'transparent tape', [item('Transparent tape, pack of 6', 12, 'Three quarter inch by 1,000 inch rolls.', { form: 'rolls' }), item('Desk tape dispenser', 7, 'Weighted base, holds one inch core rolls.', { form: 'dispenser' })], { everyday: ['clear tape'], group: 'tape' }),
  family('correction-tape', 'Office supplies', 'correction tape', [item('Correction tape, pack of 10', 15, 'One line width, tear resistant film.')], { group: 'tape' }),

  // AV equipment
  family('conference-display', 'AV equipment', 'conference room display', [kept('CAT-1009', { size: '75 inch' }), ...grid('Conference room display, {size}', { size: [['55 inch', 0], ['65 inch', 520], ['86 inch', 2900]] }, 980, '4K, {size}, wall mount included.')], { everyday: ['TV'], group: 'monitor', preferred: 2 }),
  family('projector', 'AV equipment', 'projector', [kept('CAT-1015', { style: 'portable' }), item('Projector, conference room', 1450, '1080p, 5,000 lumens, lens shift.', { style: 'conference room' }), item('Projector, short throw', 1180, '1080p, 4,000 lumens, 100 inch image from 4 ft.', { style: 'short throw' })], { group: 'projector', main: true }),
  family('projection-screen', 'AV equipment', 'projection screen', [item('Projection screen, wall mount 100 inch', 240, 'Manual pull down, matte white.', { style: 'wall mount' }), item('Projection screen, tripod 70 inch', 130, 'Portable, folds into its case.', { style: 'tripod' }), item('Projection screen, motorized 120 inch', 780, 'Ceiling recessed, remote control.', { style: 'motorized' })], { group: 'projector', everyday: ['projector screen'] }),
  family('projector-mount', 'AV equipment', 'projector ceiling mount', [item('Projector ceiling mount', 85, 'Universal plate, tilt and swivel, 50 lb rating.')], { group: 'projector' }),
  family('speakerphone', 'AV equipment', 'speakerphone', grid('Speakerphone, {connection}', { connection: [['USB', 0], ['wireless', 80]] }, 150, '{connection}, 360 degree pickup, echo reduction.'), { everyday: ['conference phone'] }),
  family('microphone', 'AV equipment', 'microphone', grid('Microphone, {style}', { style: [['USB desktop', 0], ['wireless lapel', 150], ['ceiling array', 1280]] }, 110, '{style}, cardioid pickup.'), { everyday: ['mic'] }),
  family('presentation-remote', 'AV equipment', 'presentation remote', grid('Presentation remote, {style}', { style: [['basic', 0], ['with laser pointer', 22]] }, 29, '{style}, 2.4 GHz receiver, 50 ft range.'), { everyday: ['slide clicker'] }),
  family('display-cart', 'AV equipment', 'display cart', grid('Display cart, mobile, up to {fits}', { fits: [['65 inch', 0], ['86 inch', 190]] }, 310, 'Rolling stand, height adjustable, holds a display up to {fits}.'), { everyday: ['TV stand'], group: 'monitor' }),

  // Lab
  family('glassware-set', 'Lab', 'lab glassware set', [kept('CAT-1010', { size: '42 pieces' }), item('Lab glassware set, 80 pieces', 1320, 'Borosilicate, 80 pieces, storage rack.', { size: '80 pieces' })]),
  family('beakers', 'Lab', 'beakers', grid('Beakers, {volume}, pack of 6', { volume: [['250 mL', 0], ['600 mL', 14], ['1,000 mL', 33]] }, 38, 'Borosilicate, graduated, {volume}.')),
  family('cylinders', 'Lab', 'graduated cylinders', grid('Graduated cylinders, {volume}, pack of 2', { volume: [['100 mL', 0], ['500 mL', 27]] }, 41, 'Borosilicate, hexagonal base, {volume}.'), {}),
  family('pipette', 'Lab', 'pipette', grid('Pipette, adjustable, {volume}', { volume: [['100 microliter', 0], ['10 microliter', 0], ['1,000 microliter', 0]] }, 265, 'Single channel, adjustable up to {volume}, autoclavable.'), { group: 'pipette', main: true }),
  family('pipette-tips', 'Lab', 'pipette tips', grid('Pipette tips, {volume}, rack of 96', { volume: [['200 microliter', 0], ['10 microliter', 0], ['1,000 microliter', 3]] }, 9, 'Sterile, low retention, {volume}.'), { group: 'pipette' }),
  family('lab-coat', 'Lab', 'lab coat', grid('Lab coat, {size}', { size: [['medium', 0], ['small', 0], ['large', 0], ['extra large', 3]] }, 36, 'Knee length, snap front, size {size}.')),
  family('balance', 'Lab', 'laboratory balance', [item('Laboratory balance, precision', 890, 'Reads to 0.01 g, 2,200 g capacity.', { style: 'precision' }), item('Laboratory balance, analytical', 2650, 'Reads to 0.1 mg, 220 g capacity, draft shield.', { style: 'analytical' })], { everyday: ['lab scale'] }),
  family('microscope', 'Lab', 'microscope', [item('Microscope, compound binocular', 1150, '40x to 1,000x, LED lamp, mechanical stage.', { style: 'compound binocular' }), item('Microscope, stereo', 780, '7x to 45x zoom, ring light.', { style: 'stereo' })], { group: 'microscope', main: true }),
  family('microscope-slides', 'Lab', 'microscope slides', [item('Microscope slides, box of 72', 12, 'Plain glass, ground edges.')], { group: 'microscope' }),

  // Facilities
  family('hex-bolts', 'Facilities', 'hex bolts', [kept('CAT-1006', { thread: 'M6' }), ...grid('{thread} hex bolts, box of 100', { thread: [['M8', 0], ['M10', 13], ['M12', 29]] }, 26, 'Zinc plated, grade 8.8, {thread} thread.')], { twin: 'SUP-007' }),
  family('hex-nuts', 'Facilities', 'hex nuts', grid('{thread} hex nuts, box of 100', { thread: [['M6', 0], ['M8', 3], ['M10', 7]] }, 9, 'Zinc plated, {thread} thread.')),
  family('flat-washers', 'Facilities', 'flat washers', grid('{thread} flat washers, box of 100', { thread: [['M6', 0], ['M8', 2], ['M10', 4]] }, 6, 'Zinc plated, fits {thread} bolts.')),
  family('led-lamp', 'Facilities', 'LED lamp', [item('LED lamp, A19, 9 W daylight, pack of 6', 17, '800 lumens, 5,000 K, medium base.', { style: '9 W daylight' }), item('LED lamp, A19, 9 W soft white, pack of 6', 17, '800 lumens, 2,700 K, medium base.', { style: '9 W soft white' }), item('LED lamp, A19, 15 W daylight, pack of 6', 25, '1,600 lumens, 5,000 K, medium base.', { style: '15 W daylight' }), item('LED tube, 4 ft, pack of 10', 72, '1,800 lumens, 4,000 K, ballast bypass.', { style: '4 ft tube' })], { everyday: ['light bulbs'], twin: 'SUP-016' }),
  family('air-filter', 'Facilities', 'air filter', grid('Air filter, {size} by 1, pack of 6', { size: [['20 by 20', 4], ['16 by 20', 0], ['20 by 25', 9]] }, 42, 'Pleated, MERV 8, {size} by 1 inch.'), { everyday: ['furnace filter'] }),
  family('extension-cord', 'Facilities', 'extension cord', grid('Extension cord, {length}', { length: [['50 ft', 17], ['25 ft', 0], ['100 ft', 49]] }, 21, '12 gauge, outdoor rated, {length}.'), { twin: 'SUP-016' }),
  family('step-ladder', 'Facilities', 'step ladder', grid('Step ladder, {height}', { height: [['6 ft', 38], ['4 ft', 0], ['8 ft', 92]] }, 74, 'Fiberglass, 300 lb rating, {height}.')),
  family('cable-ties', 'Facilities', 'cable ties', grid('Cable ties, {length}, pack of 100', { length: [['8 inch', 0], ['14 inch', 5]] }, 6, 'Nylon, {length}, 50 lb tensile.'), { everyday: ['zip ties'] }),
  family('duct-tape', 'Facilities', 'duct tape', [item('Duct tape, 2 inch by 60 yard', 9, 'Silver, 9 mil, hand tearable.')], { group: 'tape' }),
  family('electrical-tape', 'Facilities', 'electrical tape', [item('Electrical tape, black, pack of 10', 13, 'Vinyl, three quarter inch by 66 ft.')], { group: 'tape' }),

  // Safety
  family('protective-eyewear', 'Safety', 'protective eyewear', grid('Protective eyewear, {lens}', { lens: [['clear', 0], ['tinted', 1], ['over-glasses', 4]] }, 5, 'Impact rated, anti-fog, {lens} lens.'), { everyday: ['safety glasses', 'safety goggles'], twin: 'SUP-007' }),
  family('earplugs', 'Safety', 'earplugs', [item('Earplugs, foam, box of 200', 28, 'Disposable, 32 dB reduction, individually wrapped pairs.')], { everyday: ['ear plugs'] }),
  family('earmuffs', 'Safety', 'earmuffs', grid('Earmuffs, {style}', { style: [['standard', 0], ['electronic', 46]] }, 23, '{style}, 26 dB reduction, padded headband.'), { everyday: ['ear protection'] }),
  family('hard-hat', 'Safety', 'hard hat', grid('Hard hat, {color}', { color: [['white', 0], ['yellow', 0], ['orange', 0]] }, 18, 'Ratchet suspension, vented, {color}.'), { everyday: ['safety helmet'] }),
  family('hi-vis-vest', 'Safety', 'high-visibility vest', grid('High-visibility vest, {size}', { size: [['large', 0], ['medium', 0], ['extra large', 1]] }, 11, 'Class 2, mesh, zipper front, size {size}.'), { everyday: ['reflective vest', 'safety vest'] }),
  family('nitrile-gloves', 'Safety', 'nitrile exam gloves', grid('Nitrile exam gloves, {size}, box of 100', { size: [['medium', 0], ['small', 0], ['large', 0], ['extra large', 1]] }, 13, 'Powder free, 4 mil, size {size}.'), { everyday: ['disposable gloves', 'rubber gloves'], group: 'gloves', twin: 'SUP-007' }),
  family('work-gloves', 'Safety', 'leather work gloves', grid('Leather work gloves, {size}', { size: [['large', 0], ['medium', 0], ['extra large', 1]] }, 16, 'Cowhide palm, safety cuff, size {size}.'), { group: 'gloves' }),
  family('cut-gloves', 'Safety', 'cut-resistant gloves', grid('Cut-resistant gloves, {size}', { size: [['medium', 0], ['large', 0]] }, 12, 'Level A4, coated palm, size {size}.'), { group: 'gloves' }),
  family('respirator', 'Safety', 'respirator', [item('Respirator, disposable N95, box of 20', 24, 'Cup style, two straps, nose clip.', { style: 'disposable' }), item('Respirator, half face, medium', 31, 'Reusable, takes twin cartridges, medium.', { style: 'half face medium' }), item('Respirator, half face, large', 31, 'Reusable, takes twin cartridges, large.', { style: 'half face large' })], { everyday: ['dust mask', 'face mask'] }),
  family('first-aid-kit', 'Safety', 'first aid kit', grid('First aid kit, {size}', { size: [['50 person', 34], ['25 person', 0], ['100 person', 88]] }, 39, 'Wall mount metal case, serves {size}.')),
  family('fire-extinguisher', 'Safety', 'fire extinguisher', grid('Fire extinguisher, ABC, {weight}', { weight: [['5 lb', 0], ['10 lb', 34]] }, 58, 'Dry chemical, rechargeable, {weight}, wall bracket.')),

  // Janitorial
  family('waste-receptacle', 'Janitorial', 'waste receptacle', grid('Waste receptacle, {volume}', { volume: [['13 gallon', 12], ['7 gallon', 0], ['23 gallon', 27], ['44 gallon', 51]] }, 16, 'Plastic, {volume}, open top.'), { everyday: ['trash can', 'garbage can'], twin: 'SUP-015' }),
  family('can-liners', 'Janitorial', 'can liners', grid('Can liners, {volume}, case of 250', { volume: [['13 gallon', 0], ['33 gallon', 11], ['45 gallon', 17], ['55 gallon', 26]] }, 23, 'Low density, {volume}, black.'), { everyday: ['trash bags', 'garbage bags'], twin: 'SUP-015' }),
  family('paper-towels', 'Janitorial', 'paper towels', grid('Paper towels, {style}', { style: [['multifold, case of 4,000', 0], ['roll, case of 12', 9], ['center pull, case of 6', 14]] }, 36, 'White, one ply, {style}.')),
  family('bath-tissue', 'Janitorial', 'bath tissue', grid('Bath tissue, {style}', { style: [['standard roll, case of 96', 0], ['jumbo roll, case of 12', 6]] }, 52, 'Two ply, septic safe, {style}.'), { everyday: ['toilet paper'] }),
  family('facial-tissue', 'Janitorial', 'facial tissue', grid('Facial tissue, {style}', { style: [['flat box, case of 30', 0], ['cube box, case of 36', 7]] }, 34, 'Two ply, {style}.'), { everyday: ['tissues'] }),
  family('hand-soap', 'Janitorial', 'hand soap', grid('Hand soap, foaming, {style}', { style: [['refill 1,200 mL, case of 4', 22], ['pump bottle, case of 12', 0]] }, 31, 'Fragrance free, {style}.')),
  family('hand-sanitizer', 'Janitorial', 'hand sanitizer', grid('Hand sanitizer, gel, {style}', { style: [['8 oz pump, case of 12', 0], ['1 gallon refill', 3]] }, 29, '70 percent alcohol, {style}.')),
  family('disinfecting-wipes', 'Janitorial', 'disinfecting wipes', [item('Disinfecting wipes, canister of 75, case of 6', 27, 'Bleach free, lemon scent.')]),
  family('all-purpose-cleaner', 'Janitorial', 'all-purpose cleaner', grid('All-purpose cleaner, {style}', { style: [['32 oz spray, case of 12', 0], ['1 gallon concentrate', -14]] }, 38, 'Neutral pH, {style}.'), { everyday: ['cleaning spray'] }),
  family('glass-cleaner', 'Janitorial', 'glass cleaner', [item('Glass cleaner, 32 oz spray, case of 12', 33, 'Ammonia free, streak free.')], { everyday: ['window cleaner'] }),
  family('wet-mop', 'Janitorial', 'wet mop', grid('Wet mop, {style}', { style: [['cotton', 0], ['microfiber', 6]] }, 14, 'Looped end, {style} head, 60 inch handle.'), { group: 'mop' }),
  family('mop-bucket', 'Janitorial', 'mop bucket', [item('Mop bucket with wringer, 35 quart', 68, 'Side press wringer, rolling casters.')], { group: 'mop' }),
  family('push-broom', 'Janitorial', 'push broom', grid('Push broom, {width}', { width: [['24 inch', 0], ['36 inch', 9]] }, 27, 'Medium bristle, {width} head, steel handle.')),
  family('vacuum', 'Janitorial', 'vacuum cleaner', grid('Vacuum cleaner, {style}', { style: [['upright', 0], ['backpack', 160], ['canister', 70]] }, 230, 'Commercial, {style}, 40 ft cord.'), { group: 'vacuum' }),
  family('vacuum-bags', 'Janitorial', 'vacuum bags', [item('Vacuum bags, pack of 10', 19, 'Fits the upright and canister models, filtered.')], { group: 'vacuum' }),
  family('entrance-mat', 'Janitorial', 'entrance mat', grid('Entrance mat, {size}', { size: [['3 by 5 ft', 0], ['4 by 6 ft', 31]] }, 49, 'Rubber backed, scraper surface, {size}.'), { group: 'mat', everyday: ['door mat'] }),
  family('anti-fatigue-mat', 'Janitorial', 'anti-fatigue mat', grid('Anti-fatigue mat, {size}', { size: [['2 by 3 ft', 0], ['3 by 5 ft', 38]] }, 42, 'Foam, beveled edge, {size}.'), { group: 'mat', everyday: ['standing mat'] }),

  // Breakroom
  family('coffee-brewer', 'Breakroom', 'coffee brewer', grid('Coffee brewer, {style}', { style: [['12 cup', 0], ['single serve', 55], ['thermal carafe 10 cup', 70], ['airpot 2.2 liter', 240]] }, 64, '{style}, auto shutoff.'), { everyday: ['coffee maker', 'coffee machine'], group: 'coffee', twin: 'SUP-015' }),
  family('ground-coffee', 'Breakroom', 'ground coffee', grid('Ground coffee, {roast}, case of 42 packs', { roast: [['medium roast', 0], ['dark roast', 0], ['decaf', 4]] }, 46, 'Portion packs for a 12 cup brewer, {roast}.'), { group: 'coffee' }),
  family('coffee-pods', 'Breakroom', 'single-serve coffee pods', grid('Single-serve coffee pods, {roast}, box of 96', { roast: [['medium roast', 0], ['dark roast', 0], ['decaf', 3]] }, 52, 'For single serve brewers, {roast}.'), { group: 'coffee' }),
  family('hot-cups', 'Breakroom', 'hot beverage cups', grid('Hot beverage cups, {size}, case of 1,000', { size: [['12 oz', 9], ['8 oz', 0], ['16 oz', 17]] }, 58, 'Paper, poly lined, {size}.'), { everyday: ['coffee cups', 'paper cups'], group: 'cups' }),
  family('cup-lids', 'Breakroom', 'hot cup lids', [item('Hot cup lids, case of 1,000', 41, 'Sip through, fits 12 oz and 16 oz hot beverage cups.')], { group: 'cups' }),
  family('refrigerator', 'Breakroom', 'compact refrigerator', grid('Compact refrigerator, {volume}', { volume: [['3.2 cubic foot', 60], ['1.7 cubic foot', 0], ['4.5 cubic foot', 130]] }, 140, '{volume}, reversible door, adjustable shelves.'), { everyday: ['mini fridge'], twin: 'SUP-015' }),
  family('microwave', 'Breakroom', 'microwave oven', grid('Microwave oven, {volume}', { volume: [['1.1 cubic foot', 45], ['0.7 cubic foot', 0], ['1.6 cubic foot', 110]] }, 85, '{volume}, turntable, ten power levels.')),
  family('water-dispenser', 'Breakroom', 'water dispenser', grid('Water dispenser, {style}', { style: [['freestanding', 90], ['countertop', 0]] }, 130, 'Hot and cold, {style}, takes 5 gallon bottles.'), { everyday: ['water cooler'] }),
  family('cutlery', 'Breakroom', 'cutlery kits', [item('Cutlery kits, case of 250', 37, 'Fork, knife, spoon and napkin, individually wrapped.')], { everyday: ['plastic forks'] }),
  family('creamer', 'Breakroom', 'coffee creamer', grid('Coffee creamer, {style}', { style: [['liquid singles, box of 180', 0], ['powder canister, case of 12', 12]] }, 18, 'Shelf stable, {style}.'), { group: 'coffee' }),

  // Packaging
  family('corrugated-box', 'Packaging', 'corrugated box', grid('Corrugated box, {size}, bundle of 25', { size: [['12 by 12 by 12', 0], ['18 by 12 by 12', 9], ['24 by 18 by 18', 31]] }, 24, 'Single wall, 32 ECT, {size} inches.'), { everyday: ['cardboard box', 'shipping box'], twin: 'SUP-007' }),
  family('sealing-tape', 'Packaging', 'carton sealing tape', grid('Carton sealing tape, {color}, case of 36', { color: [['clear', 0], ['tan', 0]] }, 62, '2 inch by 110 yard, 1.9 mil, {color}.'), { everyday: ['packing tape'], group: 'tape' }),
  family('tape-gun', 'Packaging', 'handheld tape dispenser', [item('Handheld tape dispenser', 14, 'Pistol grip, fits 2 inch carton sealing tape.')], { everyday: ['tape gun'], group: 'tape' }),
  family('stretch-film', 'Packaging', 'stretch film', [item('Stretch film, hand roll, 18 inch, case of 4', 58, '80 gauge, 1,500 ft per roll.', { style: 'hand roll' }), item('Stretch film, machine roll, 20 inch', 71, '80 gauge, 5,000 ft.', { style: 'machine roll' })], { everyday: ['pallet wrap'] }),
  family('bubble-cushioning', 'Packaging', 'bubble cushioning roll', grid('Bubble cushioning roll, {width} by 250 ft', { width: [['12 inch', 0], ['24 inch', 19]] }, 27, 'Perforated every 12 inches, {width} wide.'), {}),
  family('poly-mailers', 'Packaging', 'poly mailers', grid('Poly mailers, {size}, case of 500', { size: [['10 by 13', 0], ['14.5 by 19', 34]] }, 44, 'Self seal, 2.5 mil, {size} inches.'), { everyday: ['shipping bags'], group: 'mailers' }),
  family('padded-mailers', 'Packaging', 'padded mailers', grid('Padded mailers, {size}, case of 100', { size: [['8.5 by 12', 0], ['10.5 by 16', 14]] }, 39, 'Self seal, bubble lined, {size} inches.'), { everyday: ['padded envelopes'], group: 'mailers' }),
  family('shipping-labels', 'Packaging', 'shipping labels', [item('Shipping labels, 4 by 6, roll of 500', 16, 'Thermal, perforated, permanent adhesive.', { form: 'roll of 500' }), item('Shipping labels, sheets, box of 1,000', 28, 'Ten labels per sheet, laser and inkjet.', { form: 'sheets' })], { group: 'label' }),

  // Tools
  family('hand-truck', 'Tools', 'hand truck', [item('Hand truck, steel, 600 lb', 92, 'Loop handle, 10 inch pneumatic wheels.', { style: 'steel' }), item('Hand truck, convertible, 800 lb', 178, 'Converts to a four wheel platform.', { style: 'convertible' }), item('Hand truck, aluminum, 500 lb', 146, 'Folding nose plate, 8 inch solid wheels.', { style: 'aluminum' })], { everyday: ['dolly'], twin: 'SUP-016' }),
  family('utility-cart', 'Tools', 'utility cart', grid('Utility cart, {shelves}', { shelves: [['2 shelf', 0], ['3 shelf', 38]] }, 124, 'Plastic, 500 lb rating, {shelves}.'), { everyday: ['rolling cart'] }),
  family('cordless-drill', 'Tools', 'cordless drill', grid('Cordless drill, {voltage}', { voltage: [['20 V', 60], ['12 V', 0]] }, 89, '{voltage}, two batteries, charger and case.'), { group: 'drill', twin: 'SUP-016' }),
  family('drill-bits', 'Tools', 'drill bit set', grid('Drill bit set, {count}', { count: [['14 piece', 0], ['29 piece', 24]] }, 19, 'Titanium coated, {count}, indexed case.'), { group: 'drill' }),
  family('screwdriver-set', 'Tools', 'screwdriver set', grid('Screwdriver set, {count}', { count: [['12 piece', 13], ['6 piece', 0], ['32 piece', 30]] }, 17, 'Cushion grip, magnetic tips, {count}.')),
  family('adjustable-wrench', 'Tools', 'adjustable wrench', grid('Adjustable wrench, {length}', { length: [['10 inch', 6], ['8 inch', 0], ['12 inch', 13]] }, 18, 'Chrome vanadium, {length}, laser etched scale.')),
  family('tape-measure', 'Tools', 'tape measure', grid('Tape measure, {length}', { length: [['25 ft', 6], ['16 ft', 0], ['35 ft', 13]] }, 12, 'Magnetic hook, {length}, belt clip.'), { group: 'tape', everyday: ['measuring tape'] }),
  family('utility-knife', 'Tools', 'utility knife', [item('Utility knife, retractable', 9, 'Three position slide, stores five blades.')], { everyday: ['box cutter'], group: 'knife' }),
  family('knife-blades', 'Tools', 'utility knife blades', [item('Utility knife blades, pack of 100', 16, 'Heavy duty, two notch, dispenser pack.')], { group: 'knife' }),
  family('flashlight', 'Tools', 'flashlight', grid('Flashlight, LED, {style}', { style: [['handheld', 0], ['headlamp', 5], ['rechargeable', 23]] }, 21, '{style}, 500 lumens, water resistant.'), {}),
]

/** Things an employee might ask for that this catalog does not carry. A near one shares a head word with something it does. */
export const ABSENT: { thing: string; near: boolean }[] = [
  { thing: 'massage chair', near: true },
  { thing: 'piano keyboard', near: true },
  { thing: 'pool table', near: true },
  { thing: 'virtual reality headset', near: true },
  { thing: 'bicycle rack', near: true },
  { thing: 'aquarium water filter', near: true },
  { thing: 'camera drone', near: false },
  { thing: 'electric scooter', near: false },
  { thing: 'treadmill', near: false },
  { thing: 'acoustic guitar', near: false },
  { thing: 'camping tent', near: false }
]

/** How a browsing employee would name each category. */
export const CATEGORY_PLAIN: Record<string, string> = {
  'IT hardware': 'computers and IT hardware',
  'IT accessories': 'computer accessories',
  Furniture: 'office furniture',
  'Office supplies': 'office supplies',
  'AV equipment': 'audio visual equipment',
  Lab: 'lab supplies',
  Facilities: 'facilities and maintenance hardware',
  Safety: 'safety gear',
  Janitorial: 'janitorial and cleaning supplies',
  Breakroom: 'breakroom supplies',
  Packaging: 'packaging and shipping supplies',
  Tools: 'tools'
}

import type { TopologyNode } from "../types";
import type { BusinessTemplate } from "./businessTemplates";

type AcctTuple = [code: string, name: string, type: BusinessTemplate["accounts"][number]["type"], category: string];
type NodeTuple = [id: string, type: TopologyNode["type"], label: string, x: number, y: number, category: string | null, formula: string, color: string, valueCents: number];
type LinkTuple = [id: string, source: string, target: string, weight: number];

const mkTpl = (
  id: string,
  name: string,
  description: string,
  accts: AcctTuple[],
  topoName: string,
  nodes: NodeTuple[],
  links: LinkTuple[],
): BusinessTemplate => ({
  id,
  name,
  description,
  accounts: accts.map(([code, acctName, type, category]) => ({ code, name: acctName, type, category })),
  topology: {
    name: topoName,
    nodes: nodes.map(([nid, type, label, x, y, category, formula, color, valueCents]) => ({
      id: nid,
      type,
      label,
      position: { x, y },
      config: { ...(category ? { filter: { category } } : {}), formula, color },
      valueCents,
    }) as TopologyNode),
    links: links.map(([lid, source, target, weight]) => ({ id: lid, source, target, weight })),
  },
});

export const INDUSTRY_BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = {
  "agriculture": mkTpl("agriculture", "Agriculture & Farming", "Best for livestock, crops, and organic farms tracking feed, equipment, and subsidies.", [
    ["1010","Farm Operating Checking","asset","Cash"],
    ["1210","Grain & Crop Inventory","asset","Inventory"],
    ["1220","Livestock Inventory","asset","Inventory"],
    ["1500","Land & Buildings","asset","Fixed Assets"],
    ["1510","Tractors & Machinery","asset","Fixed Assets"],
    ["4000","Crop Sales Revenue","income","Sales"],
    ["4100","Livestock Sales Revenue","income","Sales"],
    ["4200","Government Subsidies","income","Subsidies"],
    ["5000","Feed, Seed & Fertilizer","expense","Direct Costs"],
    ["5100","Fuel & Oil (Machinery)","expense","Operations"],
    ["5200","Farm Labor & Wages","expense","Labor"],
    ["5300","Veterinary & Livestock Care","expense","Operations"]
  ], "Agriculture Yield Flow", [
    ["n1","source","Total Farm Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","source","Subsidies",100,220,"Subsidies","sum","#3b82f6",0],
    ["n3","transform","Feed & Crop Costs",300,100,"Direct Costs","sum","#f59e0b",0],
    ["n4","transform","Labor & Fleet",300,220,"Labor","sum","#ef4444",0],
    ["n5","sink","Net Farm Yield",500,160,null,"sum","#6366f1",0]
  ], [["l1","n1","n5",1], ["l2","n2","n5",1], ["l3","n3","n5",-1], ["l4","n4","n5",-1]]),
  "healthcare": mkTpl("healthcare", "Healthcare & Medical Clinic", "Best for medical practices, private clinics, dentist surgeries, and physical therapists.", [
    ["1010","Operating checking","asset","Cash"],
    ["1200","Accounts Receivable","asset","Receivables"],
    ["1240","Medical Supplies Inventory","asset","Inventory"],
    ["1520","Medical & Lab Equipment","asset","Fixed Assets"],
    ["4000","Patient Service Revenue","income","Sales"],
    ["4100","Insurance Reimbursements","income","Sales"],
    ["5000","Medical Supplies Used","expense","COGS"],
    ["5100","Nursing & Clinical Wages","expense","Labor"],
    ["5200","Malpractice Insurance","expense","Operations"],
    ["5300","Clinic Rent & Utilities","expense","Overhead"]
  ], "Patient Clinic Margin", [
    ["n1","source","Patient & Insurance Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Clinical Supplies",300,60,"COGS","sum","#f59e0b",0],
    ["n3","transform","Nursing & Medical Salaries",300,160,"Labor","sum","#ef4444",0],
    ["n4","sink","Clinic Gross Operating Profit",500,110,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "logistics": mkTpl("logistics", "Logistics & Fleet Transport", "Best for trucking companies, delivery networks, freight handlers, and logistics operations.", [
    ["1010","Main checking","asset","Cash"],
    ["1050","Fuel Card Prepayments","asset","Cash"],
    ["1530","Fleet Vehicles (Trucks/Vans)","asset","Fixed Assets"],
    ["4000","Freight Logistics Revenue","income","Sales"],
    ["4100","Warehousing Fees Received","income","Sales"],
    ["5000","Diesel & Fuel Costs","expense","Operations"],
    ["5100","Vehicle Maintenance & Tires","expense","Operations"],
    ["5200","Driver Wages & Labor","expense","Labor"],
    ["5300","Tolls, Permits & Cargo Insurance","expense","Overhead"]
  ], "Fleet Contribution Margin", [
    ["n1","source","Freight Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Fuel Expenses",300,50,"Operations","sum","#f59e0b",0],
    ["n3","transform","Drivers Salaries",300,150,"Labor","sum","#ef4444",0],
    ["n4","sink","Fleet Gross Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "subscription_box": mkTpl("subscription_box", "Subscription Box / D2C", "Best for recurring box delivery models, curated kits, and monthly product subscriptions.", [
    ["1010","Stripe Merchant checking","asset","Cash"],
    ["1220","Sourced Goods & Box Inventory","asset","Inventory"],
    ["2200","Unearned/Deferred Subscriptions","liability","Revenue"],
    ["4000","Recurring Box Subscriptions","income","Sales"],
    ["4100","Individual Box Add-on Sales","income","Sales"],
    ["5000","Curated Goods & Sourcing","expense","COGS"],
    ["5100","Fulfillment & Box Materials","expense","COGS"],
    ["5200","Shipping & Postage (USPS/UPS)","expense","COGS"],
    ["5300","Customer Acquisition Cost (Ad spend)","expense","Marketing"]
  ], "Box Economics & LTV", [
    ["n1","source","Recurring Sub Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Direct Sourcing & Pack",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","Ad CAC",300,150,"Marketing","sum","#ef4444",0],
    ["n4","sink","Net Subscriber Contribution",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "construction": mkTpl("construction", "Construction & Contracting", "Best for general builders, commercial developers, architects, and specialty trade contractors.", [
    ["1010","Escrow Project checking","asset","Cash"],
    ["1210","Progress Billings Receivable","asset","Receivables"],
    ["1225","Retainage Withheld Receivable","asset","Receivables"],
    ["1540","Heavy Equipment Asset","asset","Fixed Assets"],
    ["2000","Accounts Payable","liability","Payables"],
    ["4000","Progress Contract Revenue","income","Sales"],
    ["5000","Direct Materials (Wood/Steel)","expense","COGS"],
    ["5100","Subcontractors Outlay","expense","Labor"],
    ["5200","Heavy Equipment Rental","expense","Operations"],
    ["5300","Permits, Plans & Municipal Fees","expense","Operations"]
  ], "Contract Job Margin", [
    ["n1","source","Job Billings Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Materials & Equipment",300,60,"COGS","sum","#f59e0b",0],
    ["n3","transform","Subcontractors Outlay",300,160,"Labor","sum","#ef4444",0],
    ["n4","sink","Job Gross Profit",500,110,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "automotive": mkTpl("automotive", "Automotive Service & Repair", "Best for mechanic garages, auto repair centers, custom detailers, and panel beaters.", [
    ["1010","Garage checking Account","asset","Cash"],
    ["1235","Spare Parts Inventory","asset","Inventory"],
    ["1550","Hydraulic Lifts & Shop Tools","asset","Fixed Assets"],
    ["4000","Mechanic Labor Billings","income","Sales"],
    ["4100","Auto Parts Markup Sales","income","Sales"],
    ["5000","Auto Parts Wholesale Cost","expense","COGS"],
    ["5100","Mechanic Technician Wages","expense","Labor"],
    ["5200","Shop Supplies & Lubricants","expense","Operations"],
    ["5300","Specialty Tool Depreciation","expense","Overhead"]
  ], "Garage Service Margin", [
    ["n1","source","Repair & Parts Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Wholesale Parts",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","Mechanic Labor Cost",300,150,"Labor","sum","#ef4444",0],
    ["n4","sink","Shop Operating Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "renewable_energy": mkTpl("renewable_energy", "Renewable Energy Utility", "Best for solar installers, microgrid operations, biomass plants, and green credit managers.", [
    ["1010","Main checking","asset","Cash"],
    ["1560","Solar Arrays & Inverters","asset","Fixed Assets"],
    ["2210","Unearned Green Energy Grants","liability","Revenue"],
    ["4000","Grid Sales Energy Output","income","Sales"],
    ["4100","Solar Panel System Installs","income","Sales"],
    ["4200","Carbon Credits Trade","income","Sales"],
    ["5000","Solar Panels & Silicon Sourcing","expense","COGS"],
    ["5100","Electrician & Crew Labor","expense","Labor"],
    ["5200","Inverter Grid-Interconnection Cost","expense","Operations"],
    ["5300","Grid Maintenance Service","expense","Operations"]
  ], "Green Energy Profitability", [
    ["n1","source","Energy, Solar & Credits",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Silicon & Interconnects",300,60,"COGS","sum","#f59e0b",0],
    ["n3","transform","Electricians Wages",300,160,"Labor","sum","#ef4444",0],
    ["n4","sink","Green EBITDA Yield",500,110,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "import_export": mkTpl("import_export", "Import / Export Trade", "Best for international wholesalers, trade brokers, logistics handlers, and customs clearing.", [
    ["1010","Multi-Currency Bank checking","asset","Cash"],
    ["1215","Inventory Assets In Transit","asset","Inventory"],
    ["2000","Accounts Payable (Overseas)","liability","Payables"],
    ["4000","Wholesale Trade Orders","income","Sales"],
    ["5000","Customs Duties, Tariffs & Fees","expense","COGS"],
    ["5100","Ocean & Air Freight Carrier","expense","COGS"],
    ["5200","Port Clearance & Warehousing","expense","Operations"],
    ["5300","Forex Hedging Gains/Losses","expense","Operations"]
  ], "Trade Order Net Yield", [
    ["n1","source","Trade Wholesale Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Tariffs, Tariffs & Duties",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","Air & Ocean Freight",300,150,"Operations","sum","#ef4444",0],
    ["n4","sink","Net Trade Yield",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
};

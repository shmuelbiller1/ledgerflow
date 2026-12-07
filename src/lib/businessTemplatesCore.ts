import type { TopologyNode } from "../types";
import type { BusinessTemplate } from "./businessTemplates";

type AcctTuple = [code: string, name: string, type: BusinessTemplate["accounts"][number]["type"], category: string];
type NodeTuple = [id: string, type: TopologyNode["type"], label: string, x: number, y: number, category: string | null, formula: string | null, color: string | null, valueCents: number];
type LinkTuple = [id: string, source: string, target: string, weight: number];

const mkTpl = (
  id: string, name: string, description: string, accts: AcctTuple[],
  topoName: string, nodes: NodeTuple[], links: LinkTuple[],
): BusinessTemplate => ({
  id, name, description,
  accounts: accts.map(([code, acctName, type, category]) => ({ code, name: acctName, type, category })),
  topology: {
    name: topoName,
    nodes: nodes.map(([nid, type, label, x, y, category, formula, color, valueCents]) => ({
      id: nid, type, label, position: { x, y },
      config: {
        ...(category !== null ? { filter: { category } } : {}),
        ...(formula !== null ? { formula } : {}),
        ...(color !== null ? { color } : {}),
      },
      valueCents,
    }) as TopologyNode),
    links: links.map(([lid, source, target, weight]) => ({ id: lid, source, target, weight })),
  },
});

export const CORE_BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = {
  "creative": mkTpl("creative", "Creative Project", "Best for freelancers, artists, and production houses.", [
    ["1010","Main Checking","asset","Cash"],
    ["1200","Accounts Receivable","asset","Receivables"],
    ["2000","Accounts Payable","liability","Payables"],
    ["4000","Project Revenue","income","Sales"],
    ["5000","Software Subscriptions","expense","Operations"],
    ["5100","Equipment Rental","expense","Production"],
    ["5200","Contractors","expense","Labor"],
    ["5300","Marketing & Portfolio","expense","Marketing"]
  ], "Creative Production Map", [
    ["n1","source","Project Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Production Costs",300,100,"Production","sum","#f59e0b",0],
    ["n3","transform","Labor",300,200,"Labor","sum","#ef4444",0],
    ["n4","sink","Net Profit",500,150,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "retail": mkTpl("retail", "E-Commerce / Retail", "Best for shops selling physical or digital goods.", [
    ["1010","Operating Account","asset","Cash"],
    ["1200","Inventory Asset","asset","Inventory"],
    ["2000","Accounts Payable","liability","Payables"],
    ["2100","Sales Tax Payable","liability","Tax"],
    ["4000","Product Sales","income","Sales"],
    ["5000","Cost of Goods Sold","expense","COGS"],
    ["5100","Shipping & Logistics","expense","Operations"],
    ["5200","Platform Fees (Shopify/Stripe)","expense","Fees"]
  ], "Retail Flow", [
    ["n1","source","Gross Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","COGS",300,100,"COGS","sum","#f59e0b",0],
    ["n3","sink","Gross Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n3",1], ["l2","n2","n3",-1]]),
  "saas": mkTpl("saas", "SaaS / Subscription", "Best for software companies with recurring revenue.", [
    ["1010","Main Bank Account","asset","Cash"],
    ["1200","Accounts Receivable","asset","Receivables"],
    ["2200","Deferred Revenue","liability","Revenue"],
    ["4000","Subscription Revenue (MRR)","income","Sales"],
    ["5000","Cloud Infrastructure (AWS/GCP)","expense","COGS"],
    ["5100","Customer Support","expense","Operations"],
    ["5200","R&D / Engineering","expense","Labor"],
    ["5300","Sales & Marketing","expense","Marketing"]
  ], "SaaS Unit Economics", [
    ["n1","source","MRR",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Hosting Costs",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","CAC (Marketing)",300,150,"Marketing","sum","#ef4444",0],
    ["n4","sink","Contribution Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "realestate": mkTpl("realestate", "Real Estate / Property", "Best for property managers and real estate investors.", [
    ["1010","Escrow Account","asset","Cash"],
    ["1500","Property Asset","asset","Fixed Assets"],
    ["2300","Mortgage Payable","liability","Debt"],
    ["2400","Tenant Deposits","liability","Deposits"],
    ["4000","Rental Income","income","Sales"],
    ["5000","Property Maintenance","expense","Operations"],
    ["5100","Property Taxes","expense","Tax"],
    ["5200","Insurance","expense","Overhead"],
    ["5300","Management Fees","expense","Fees"]
  ], "Property ROI", [
    ["n1","source","Rental Income",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","OpEx",300,100,"Operations","sum","#f59e0b",0],
    ["n3","sink","NOI (Net Operating Income)",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n3",1], ["l2","n2","n3",-1]]),
  "nonprofit": mkTpl("nonprofit", "Non-Profit / Charity", "Best for charities, foundations, and community groups.", [
    ["1010","Restricted Funds","asset","Cash"],
    ["1020","Unrestricted Funds","asset","Cash"],
    ["4000","Donations & Gifts","income","Revenue"],
    ["4100","Grants","income","Revenue"],
    ["5000","Program Services","expense","Programs"],
    ["5100","Fundraising Costs","expense","Operations"],
    ["5200","Admin & General","expense","Overhead"]
  ], "Program Efficiency", [
    ["n1","source","Total Revenue",100,100,"Revenue","sum","#10b981",0],
    ["n2","transform","Program Spend",300,50,"Programs","sum","#6366f1",0],
    ["n3","transform","Fundraising",300,150,"Operations","sum","#ef4444",0],
    ["n4","sink","Reserve Growth",500,100,null,"sum","#10b981",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "service": mkTpl("service", "Professional Services", "Best for consulting, legal, and accounting firms.", [
    ["1010","Operating Account","asset","Cash"],
    ["1200","Accounts Receivable","asset","Receivables"],
    ["2000","Accounts Payable","liability","Payables"],
    ["4000","Consulting Fees","income","Sales"],
    ["4100","Retainer Income","income","Sales"],
    ["5000","Professional Indemnity","expense","Insurance"],
    ["5100","Travel & Subsistence","expense","Operations"],
    ["5200","Sub-contractors","expense","Labor"],
    ["5300","Office Rent & Utilities","expense","Overhead"]
  ], "Service Profitability", [
    ["n1","source","Billable Revenue",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Direct Labor",300,100,"Labor","sum","#f59e0b",0],
    ["n3","sink","Operating Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n3",1], ["l2","n2","n3",-1]]),
  "manufacturing": mkTpl("manufacturing", "Manufacturing / Production", "Best for factories and product development companies.", [
    ["1010","Main Checking","asset","Cash"],
    ["1210","Raw Materials","asset","Inventory"],
    ["1220","Work in Progress","asset","Inventory"],
    ["1230","Finished Goods","asset","Inventory"],
    ["1500","Machinery & Equipment","asset","Fixed Assets"],
    ["4000","Product Sales","income","Sales"],
    ["5000","Direct Materials","expense","COGS"],
    ["5100","Direct Labor","expense","COGS"],
    ["5200","Factory Overhead","expense","COGS"]
  ], "Manufacturing Efficiency", [
    ["n1","source","Gross Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Production Cost",300,100,"COGS","sum","#f59e0b",0],
    ["n3","sink","Gross Margin",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n3",1], ["l2","n2","n3",-1]]),
  "hospitality": mkTpl("hospitality", "Hospitality / Restaurant", "Best for hotels, restaurants, and cafes.", [
    ["1010","Daily Deposits","asset","Cash"],
    ["1200","Food & Beverage Inventory","asset","Inventory"],
    ["4000","Food Sales","income","Sales"],
    ["4100","Beverage Sales","income","Sales"],
    ["5000","Food Cost","expense","COGS"],
    ["5100","Beverage Cost","expense","COGS"],
    ["5200","Kitchen Labor","expense","Labor"],
    ["5300","Front of House Labor","expense","Labor"]
  ], "Hospitality Flow", [
    ["n1","source","Total Sales",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Prime Cost (COGS+Labor)",300,100,"COGS","sum","#f59e0b",0],
    ["n3","sink","Operating Income",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
};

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

export const EXTENDED_BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = {
  "franchise": mkTpl("franchise", "Franchise Operator", "Best for local franchisees operating food, fitness, or retail outlets under a parent brand.", [
    ["1010","Store POS Cash checking","asset","Cash"],
    ["1570","Leasehold Improvements","asset","Fixed Assets"],
    ["4000","Store POS Sales Receipt","income","Sales"],
    ["5000","Franchisor Royalties (7%)","expense","Direct Costs"],
    ["5100","Brand Ad Fund Levy (3%)","expense","Direct Costs"],
    ["5200","Direct Store Supplies","expense","Operations"],
    ["5300","Store Staff wages","expense","Labor"],
    ["5400","Location Lease Rent","expense","Overhead"]
  ], "Franchise Unit EBITDA", [
    ["n1","source","Store POS Receipts",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Brand Fees & Ad Fund",300,50,"Direct Costs","sum","#f59e0b",0],
    ["n3","transform","Location Rent & Wages",300,150,"Labor","sum","#ef4444",0],
    ["n4","sink","Store EBITDA Contribution",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "software_agency": mkTpl("software_agency", "Software Agency & Dev Shop", "Best for custom web development, IT systems, and technical software consulting shops.", [
    ["1010","Primary checking","asset","Cash"],
    ["1200","Accounts Receivable","asset","Receivables"],
    ["2200","Unearned Client Retainers","liability","Revenue"],
    ["4000","Custom Dev Milestone Billings","income","Sales"],
    ["4100","Monthly Maintenance Retainers","income","Sales"],
    ["5000","Contractor Engineer Costs","expense","Labor"],
    ["5100","Dev Tools & Cloud (AWS/Sentry)","expense","COGS"],
    ["5200","Business Commissions (Sales)","expense","Labor"],
    ["5300","Office rent & services","expense","Overhead"]
  ], "Agency Billings Margin", [
    ["n1","source","Client Billings & Retainers",100,100,"Sales","sum","#10b981",0],
    ["n2","transform","Contractor Engineers",300,60,"Labor","sum","#f59e0b",0],
    ["n3","transform","Cloud Infrastructure",300,160,"COGS","sum","#ef4444",0],
    ["n4","sink","Dev Shop Net Operating Margin",500,110,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "enterprise_saas": mkTpl("enterprise_saas", "Enterprise SaaS (Global)", "Best for multi-product, multi-region enterprise software businesses.", [
    ["1010","Global Treasury Checking","asset","Cash"],
    ["1020","Regional Operating Accounts","asset","Cash"],
    ["1200","Enterprise Accounts Receivable","asset","Receivables"],
    ["1600","Capitalized Software Dev","asset","Fixed Assets"],
    ["2200","Deferred Revenue (Annual/Multi-Year)","liability","Revenue"],
    ["2210","Performance Obligations","liability","Revenue"],
    ["4000","Software Subscriptions (ARR)","income","Sales"],
    ["4100","Professional Services Revenue","income","Sales"],
    ["4200","Usage-Based Billing","income","Sales"],
    ["5000","Cloud Infrastructure & CDN","expense","COGS"],
    ["5100","Customer Success & Support","expense","Operations"],
    ["5200","R&D / Engineering","expense","Labor"],
    ["5300","Enterprise Sales Commissions","expense","Labor"],
    ["5400","Marketing & Demand Gen","expense","Marketing"],
    ["5500","G&A and Legal Compliance","expense","Overhead"]
  ], "Global Enterprise SaaS Economics", [
    ["n1","source","Total Recognized Revenue",100,150,"Sales","sum","#10b981",0],
    ["n2","transform","Cloud Infrastructure COGS",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","R&D and Engineering",300,150,"Labor","sum","#3b82f6",0],
    ["n4","transform","Sales & Marketing",300,250,"Marketing","sum","#ef4444",0],
    ["n5","sink","EBITDA (Adjusted)",600,150,null,"sum","#6366f1",0]
  ], [["l1","n1","n5",1], ["l2","n2","n5",-1], ["l3","n3","n5",-1], ["l4","n4","n5",-1]]),
  "holding_company": mkTpl("holding_company", "Holding Company / Conglomerate", "Best for multi-entity structures, holding companies, and diversified portfolios.", [
    ["1010","Parent Treasury Account","asset","Cash"],
    ["1100","Intercompany Receivables","asset","Receivables"],
    ["1200","Investments in Subsidiaries","asset","Investments"],
    ["2100","Intercompany Payables","liability","Payables"],
    ["2500","Consolidated Debt","liability","Debt"],
    ["4000","Dividends from Subsidiaries","income","Revenue"],
    ["4100","Management Fees Received","income","Revenue"],
    ["4200","Interest Income (Intercompany)","income","Revenue"],
    ["5000","Corporate G&A","expense","Overhead"],
    ["5100","Legal & Compliance Fees","expense","Overhead"],
    ["5200","Interest Expense","expense","Operations"],
    ["5300","M&A Deal Costs","expense","Operations"]
  ], "HoldCo Capital Flow", [
    ["n1","source","Subsidiary Distributions",100,100,"Revenue","sum","#10b981",0],
    ["n2","transform","Corporate Overhead",300,50,"Overhead","sum","#f59e0b",0],
    ["n3","transform","Debt Service & M&A",300,150,"Operations","sum","#ef4444",0],
    ["n4","sink","Net Distributable Cash",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "manufacturing_multi": mkTpl("manufacturing_multi", "Multi-Entity Manufacturing & Distribution", "Best for complex supply chains, multi-factory, and global distribution operations.", [
    ["1010","Consolidated Checking","asset","Cash"],
    ["1210","Raw Materials (Global)","asset","Inventory"],
    ["1220","Work in Progress (Multi-Site)","asset","Inventory"],
    ["1230","Finished Goods (Distribution)","asset","Inventory"],
    ["1500","Plant, Property & Equipment","asset","Fixed Assets"],
    ["4000","Global Product Sales","income","Sales"],
    ["4100","Intercompany Transfer Revenue","income","Sales"],
    ["5000","Direct Materials & Sourcing","expense","COGS"],
    ["5100","Global Direct Labor","expense","COGS"],
    ["5200","Factory Overhead (Multi-Site)","expense","COGS"],
    ["5300","Global Logistics & Freight","expense","Operations"],
    ["5400","Customs & Tariffs","expense","Operations"]
  ], "Global Value Chain", [
    ["n1","source","Global Sales",100,150,"Sales","sum","#10b981",0],
    ["n2","transform","Materials & Production Cost",300,50,"COGS","sum","#f59e0b",0],
    ["n3","transform","Logistics & Tariffs",300,250,"Operations","sum","#ef4444",0],
    ["n4","sink","Consolidated Gross Margin",600,150,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "private_equity": mkTpl("private_equity", "Venture Capital / Private Equity Fund", "Best for investment funds tracking LP capital, portfolio mark-to-market, and management fees.", [
    ["1010","Fund Treasury","asset","Cash"],
    ["1100","Capital Calls Receivable","asset","Receivables"],
    ["1500","Portfolio Investments (At Cost)","asset","Investments"],
    ["1510","Unrealized Mark-to-Market Gains","asset","Investments"],
    ["3000","LP Capital Contributions","equity","Equity"],
    ["3100","GP Commitments","equity","Equity"],
    ["3200","Retained Earnings / Fund Reserves","equity","Equity"],
    ["4000","Realized Gains on Exit","income","Revenue"],
    ["4100","Dividend / Interest Income","income","Revenue"],
    ["5000","Management Fees Paid to GP","expense","Operations"],
    ["5100","Fund Admin & Legal","expense","Operations"],
    ["5200","Carried Interest Allocation","expense","Operations"]
  ], "Fund Performance (IRR & MOIC)", [
    ["n1","source","Exits & Distributions",100,100,"Revenue","sum","#10b981",0],
    ["n2","transform","Management & Admin Fees",300,50,"Operations","sum","#f59e0b",0],
    ["n3","transform","Capital Deployed",300,150,"Investments","sum","#ef4444",0],
    ["n4","sink","Net Fund Value Creation",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
  "personal": mkTpl("personal", "Personal Wealth / Household", "Best for tracking personal spending, investments, and household budgets.", [
    ["1010","Main Checking","asset","Cash"],
    ["1020","Savings Account","asset","Cash"],
    ["1100","Investment Portfolio","asset","Investments"],
    ["2000","Credit Card","liability","Debt"],
    ["2100","Mortgage / Rent","liability","Housing"],
    ["4000","Salary / Income","income","Revenue"],
    ["4100","Investment Gains","income","Revenue"],
    ["5000","Housing & Utilities","expense","Housing"],
    ["5100","Groceries & Dining","expense","Food"],
    ["5200","Transportation","expense","Travel"],
    ["5300","Entertainment & Leisure","expense","Lifestyle"],
    ["5400","Healthcare & Wellness","expense","Health"],
    ["5500","Education & Learning","expense","Education"]
  ], "Household Cashflow", [
    ["n1","source","Total Income",100,100,"Revenue","sum","#10b981",0],
    ["n2","transform","Fixed Costs (Housing)",300,50,"Housing","sum","#f59e0b",0],
    ["n3","transform","Variable Spend",300,150,"Food","sum","#ef4444",0],
    ["n4","sink","Net Savings",500,100,null,"sum","#6366f1",0]
  ], [["l1","n1","n4",1], ["l2","n2","n4",-1], ["l3","n3","n4",-1]]),
};

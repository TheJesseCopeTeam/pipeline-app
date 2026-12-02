import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Plus, Home, Users, X, Calendar, Phone, Mail, MapPin, Building2,
  DollarSign, FileText, Trash2, Edit3, CheckCircle2, Circle, Briefcase,
  AlertCircle, ChevronRight, Search, TrendingUp, Clock, Package,
  Upload, Loader2, Download, Sparkles, AlertTriangle, UserCircle2,
  Landmark, Scale, PiggyBank, Percent, Bell, LogOut, Activity, Send,
  Menu
} from "lucide-react";
import {
  supabase, supabaseConfigured,
  signUp, signIn, signOut, resetPassword,
  getCurrentUser, onAuthChange,
  loadAll, upsert, remove,
  loadSettings, saveSettings,
  subscribeToTable,
} from "./supabase";

// ────────────────────────────────────────────────────────────────────────────
// Constants
// ────────────────────────────────────────────────────────────────────────────
// Milestones with `informational: true` are date references, not tasks
// (no complete checkbox, no reminder — they just record when something happened).
// Milestones with `noDate: true` don't have a date field (used for tasks
// where the date can't be predicted, like Title Contingency).
// `hint` is optional helper text shown near the field.
const LISTING_PHASE_MILESTONES = [
  { id: "listDate",       label: "Listing Date",       informational: true },
  { id: "expirationDate", label: "Listing Expiration", informational: true },
];

const PENDING_PHASE_MILESTONES = [
  { id: "mutualAcceptance",     label: "Mutual Acceptance",     informational: true },
  { id: "earnestMoney",         label: "Earnest Money Deposit" },
  { id: "inspection",           label: "Inspection Contingency" },
  { id: "septicInspection",     label: "Septic Inspection" },
  { id: "wellInspection",       label: "Well Inspection" },
  { id: "inspectionResponse",   label: "Inspection Response", noDate: true,
    hint: "Can be submitted any time within the inspection contingency period" },
  { id: "titleReview",          label: "Title Contingency", noDate: true,
    hint: "5 days after receiving title commitment" },
  { id: "appraisal",            label: "Appraisal" },
  { id: "financingContingency", label: "Financing Contingency" },
  { id: "noticeToPerform",      label: "Notice to Perform" },
  { id: "finalWalkthrough",     label: "Final Walkthrough" },
  { id: "closing",              label: "Closing / COE" },
];

function milestonesForType(type) {
  return type === "listing"
    ? [...LISTING_PHASE_MILESTONES, ...PENDING_PHASE_MILESTONES]
    : PENDING_PHASE_MILESTONES;
}

const STATUS_OPTIONS = [
  { value: "active",        label: "Active",         color: "var(--accent)" },
  { value: "pending",       label: "Pending",        color: "#c9852b" },
  { value: "underContract", label: "Under Contract", color: "#7b9a5a" },
  { value: "closed",        label: "Closed",         color: "#6b6b6b" },
  { value: "fellThrough",   label: "Fell Through",   color: "#a94d4d" },
];

// ─── Stage helpers ─────────────────────────────────────────────────────────
// Transactions are bucketed into one of three stages based on their status.
// Used by the Active/Pending/Closed tabs.
function isClosedStage(txn) {
  return txn.status === "closed" || txn.status === "fellThrough";
}
function isPendingStage(txn) {
  return txn.status === "pending" || txn.status === "underContract";
}
function isActiveStage(txn) {
  // Anything that's not pending or closed counts as active.
  return !isPendingStage(txn) && !isClosedStage(txn);
}

const FINANCING_TYPES = ["Conventional", "FHA", "VA", "USDA", "Cash", "Other"];

// Fields that are ABSOLUTELY NEVER shared with clients via the portal.
// This is enforced at the data layer in Phase 2 so it cannot be bypassed by a UI bug.
const CLIENT_PORTAL_NEVER_SHARE = [
  "commission",
  "listingCommission",
  "buyingCommission",
  "notes",              // private notes (clientNotes is separate)
  "createdAt",
  "clientPortal",       // the portal config itself
];

const CONTACT_ROLES = [
  { key: "listingBroker",  label: "Listing Broker",         icon: Briefcase },
  { key: "sellingBroker",  label: "Selling Broker",         icon: Briefcase },
  { key: "directorOfOps",  label: "Director of Operations", icon: UserCircle2 },
  { key: "escrow",         label: "Escrow Officer",         icon: Scale },
  { key: "lender",         label: "Lender",                 icon: Landmark },
];

// Default info that pre-fills for team members on new transactions.
// If Jesse's info changes, update it here.
const TEAM_DEFAULTS = {
  directorOfOps: {
    name: "Mercedes Pucci",
    company: "The Jesse Cope Team | RE/MAX Premier Group",
    phone: "360-355-0646",
    email: "jrcopesellshomes@gmail.com",
  },
};

// Build a deduped directory of all contacts across all transactions.
// Used for autocomplete suggestions in the contact name fields — if you've
// already worked with "Brandon Nickel" at Fibre Federal once, typing "Brand"
// in the next transaction's lender section will offer to fill all his info.
function getContactDirectory(transactions) {
  const map = new Map(); // key: lowercase name; value: merged contact info
  for (const txn of transactions || []) {
    if (!txn || !txn.contacts) continue;
    for (const role of CONTACT_ROLES) {
      const c = txn.contacts[role.key];
      if (!c || !c.name || !c.name.trim()) continue;
      const key = c.name.trim().toLowerCase();
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          name: c.name.trim(),
          company: c.company || "",
          phone: c.phone || "",
          email: c.email || "",
          lastSeen: txn.updatedAt || txn.createdAt || "",
        });
      } else {
        // Merge — prefer non-empty fields from later entries
        if (!existing.company && c.company) existing.company = c.company;
        if (!existing.phone && c.phone) existing.phone = c.phone;
        if (!existing.email && c.email) existing.email = c.email;
      }
    }
  }
  // Return as array, sorted alphabetically by name
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

const STORAGE_KEY = "rea_transactions_v2";
const LEGACY_KEY  = "rea_transactions_v1";
const DEFAULT_REMINDER_DAYS = 5;

// ────────────────────────────────────────────────────────────────────────────
// Utilities
// ────────────────────────────────────────────────────────────────────────────
const fmtMoney = (n) => {
  const num = parseFloat(n);
  if (isNaN(num)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(num);
};

const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

const fmtDateShort = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric" });
};

const daysUntil = (iso) => {
  if (!iso) return null;
  const d = new Date(iso + "T00:00:00");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((d - today) / (1000 * 60 * 60 * 24));
};

const formatLocalDate = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const addDays = (iso, days) => {
  if (!iso || days === null || days === undefined || days === "") return "";
  const n = parseInt(days, 10);
  if (isNaN(n)) return "";
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return formatLocalDate(d);
};

// ────────────────────────────────────────────────────────────────────────────
// Federal holiday + business day logic (real estate contract rules)
//
// Rule (matches WA NWMLS Form 21 and similar):
//   • Contract periods ≤ 5 days → business days only (skip Sat/Sun/federal holidays)
//   • Contract periods > 5 days → calendar days, but if deadline lands on a
//     weekend or holiday, push to the next business day.
// ────────────────────────────────────────────────────────────────────────────

// Returns nth occurrence of a weekday in a given month/year (1-indexed week).
// month: 1-12, weekday: 0=Sun..6=Sat
function nthWeekdayOfMonth(year, month, weekday, n) {
  const d = new Date(year, month - 1, 1);
  const offset = (weekday - d.getDay() + 7) % 7;
  d.setDate(1 + offset + (n - 1) * 7);
  return formatLocalDate(d);
}

function lastWeekdayOfMonth(year, month, weekday) {
  const d = new Date(year, month, 0); // last day of month
  const offset = (d.getDay() - weekday + 7) % 7;
  d.setDate(d.getDate() - offset);
  return formatLocalDate(d);
}

// If a fixed-date holiday falls on a weekend, observed on nearest weekday
function observedHoliday(year, month, day) {
  const d = new Date(year, month - 1, day);
  if (d.getDay() === 6)      d.setDate(d.getDate() - 1); // Sat → Fri
  else if (d.getDay() === 0) d.setDate(d.getDate() + 1); // Sun → Mon
  return formatLocalDate(d);
}

const _holidayCache = {};
function getFederalHolidays(year) {
  if (_holidayCache[year]) return _holidayCache[year];
  const list = new Set([
    observedHoliday(year, 1, 1),         // New Year's Day
    nthWeekdayOfMonth(year, 1, 1, 3),    // MLK Day (3rd Mon Jan)
    nthWeekdayOfMonth(year, 2, 1, 3),    // Presidents' Day (3rd Mon Feb)
    lastWeekdayOfMonth(year, 5, 1),      // Memorial Day (last Mon May)
    observedHoliday(year, 6, 19),        // Juneteenth
    observedHoliday(year, 7, 4),         // Independence Day
    nthWeekdayOfMonth(year, 9, 1, 1),    // Labor Day (1st Mon Sep)
    nthWeekdayOfMonth(year, 10, 1, 2),   // Columbus / Indigenous Peoples' Day
    observedHoliday(year, 11, 11),       // Veterans Day
    nthWeekdayOfMonth(year, 11, 4, 4),   // Thanksgiving (4th Thu Nov)
    observedHoliday(year, 12, 25),       // Christmas
  ]);
  _holidayCache[year] = list;
  return list;
}

function isFederalHoliday(iso) {
  if (!iso) return false;
  const year = parseInt(iso.slice(0, 4), 10);
  return getFederalHolidays(year).has(iso);
}

function isBusinessDay(iso) {
  if (!iso) return false;
  const d = new Date(iso + "T00:00:00");
  const dow = d.getDay();
  if (dow === 0 || dow === 6) return false;
  return !isFederalHoliday(iso);
}

function nextBusinessDay(iso) {
  let cur = iso;
  while (!isBusinessDay(cur)) cur = addDays(cur, 1);
  return cur;
}

// Main: compute a real-estate deadline from a base date + N days, applying the
// 5-day rule. Returns YYYY-MM-DD. baseDate is the contract reference date
// (e.g. mutual acceptance) — counting starts the day AFTER.
function computeDeadline(baseDate, daysParam) {
  if (!baseDate || daysParam === null || daysParam === undefined || daysParam === "") return "";
  const n = parseInt(daysParam, 10);
  if (isNaN(n)) return "";

  if (n <= 5) {
    // Business days only — skip Sat/Sun/federal holidays while counting
    let cur = baseDate;
    let counted = 0;
    while (counted < n) {
      cur = addDays(cur, 1);
      if (isBusinessDay(cur)) counted++;
    }
    return cur;
  } else {
    // Calendar days, then roll to next business day if deadline lands on
    // a weekend or federal holiday
    return nextBusinessDay(addDays(baseDate, n));
  }
}

const lastName = (s) => {
  if (!s) return "";
  // Handles "First Last", "First and Second Last", "Last, First"
  const trimmed = s.trim();
  if (trimmed.includes(",")) return trimmed.split(",")[0].trim();
  const parts = trimmed.split(/\s+/);
  return parts[parts.length - 1];
};

const newId = () => `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

// ────────────────────────────────────────────────────────────────────────────
// Contract parsing (Anthropic API, runs inside Claude artifacts)
// Two flows: LISTING AGREEMENT (seller signs to list) and PURCHASE CONTRACT
// (buyer + seller signs to go pending).
// ────────────────────────────────────────────────────────────────────────────
const LISTING_AGREEMENT_PROMPT = `You are extracting information from a real estate LISTING AGREEMENT (the document a seller signs to list a property — not a purchase contract).

Return ONLY a valid JSON object — no markdown, no preamble. Use null for any field you cannot determine.

{
  "address": "Full street address of the subject property",
  "city": "",
  "state": "Two-letter state code",
  "zip": "",
  "sellerName": "Seller(s) full name; join multiple with 'and'",
  "sellerPhone": "",
  "sellerEmail": "",
  "listPrice": "Number only, no currency symbol or commas",
  "listDate": "YYYY-MM-DD; the listing start date",
  "expirationDate": "YYYY-MM-DD; when the listing agreement expires",
  "commissionPercent": "Total combined commission percentage if only one is given, e.g. 5",
  "listingCommissionPercent": "Listing side commission percentage as a number, e.g. 2.5",
  "buyingCommissionPercent": "Buying/selling side commission percentage as a number, e.g. 2.5",
  "listingBroker": { "name": "", "company": "", "phone": "", "email": "" },
  "includedItems": "Personal property included (appliances, fixtures), as a comma-separated string",
  "specialTerms": "Any special listing instructions, showing notes, or terms worth recording"
}

Be conservative — only fill a field with clear information from the listing agreement.`;

const PURCHASE_CONTRACT_PROMPT = `You are extracting information from a real estate PURCHASE CONTRACT (buyer + seller agreement).

Return ONLY a valid JSON object — no markdown, no code fences, no preamble. Use null for any field you cannot determine confidently.

{
  "address": "Full street address of the subject property",
  "city": "City",
  "state": "Two-letter state code",
  "zip": "ZIP",

  "sellerName": "Seller(s) full name. If multiple, join with 'and'.",
  "buyerName": "Buyer(s) full name. If multiple, join with 'and'.",

  "purchasePrice": "Number only, no currency symbol or commas",
  "earnestMoneyAmount": "Number only",
  "downPaymentAmount": "Number only",
  "closingCostsAmount": "Number only if specified (seller-paid or buyer-paid concessions)",
  "commissionPercent": "Total combined commission percentage if only one is given (e.g. 5)",
  "listingCommissionPercent": "Listing side commission percentage as a number, e.g. 2.5",
  "buyingCommissionPercent": "Buying/selling side commission percentage as a number, e.g. 2.5",
  "financingType": "One of: Conventional, FHA, VA, USDA, Cash, Other",

  "includedItems": "Personal property included (appliances, fixtures), as a single comma-separated string",

  "mutualAcceptanceDate": "YYYY-MM-DD; the date the contract was fully signed",
  "closingDate": "YYYY-MM-DD",
  "earnestMoneyDueDate": "YYYY-MM-DD if a specific date is given",
  "earnestMoneyDays": "Integer days from mutual acceptance, if a period is given instead of a date",
  "noticeToPerformDate": "YYYY-MM-DD if a specific date is given",
  "noticeToPerformDays": "Integer days from mutual acceptance if a period is given (e.g. '3 days after mutual acceptance')",

  "inspectionDate": "YYYY-MM-DD if a specific date is given for inspection contingency end",
  "inspectionDays": "Integer days from mutual acceptance for inspection contingency, if a period is given",
  "titleReviewDays": "Integer days for title review period",
  "appraisalDays": "Integer days for appraisal contingency",
  "financingContingencyDays": "Integer days for financing contingency",
  "finalWalkthroughDaysBeforeClose": "Integer days before closing for final walkthrough",

  "wellInspectionDate": "YYYY-MM-DD if a well inspection deadline is specified",
  "septicInspectionDate": "YYYY-MM-DD if a septic inspection deadline is specified",

  "listingBroker": { "name": "", "company": "", "phone": "", "email": "" },
  "sellingBroker": { "name": "", "company": "", "phone": "", "email": "" },
  "escrowOfficer": { "name": "", "company": "", "phone": "", "email": "" },
  "lender":        { "name": "", "company": "", "phone": "", "email": "" }
}

Be conservative: only fill a field with clear information from the contract.`;

async function parsePDF(file, prompt) {
  // For small PDFs (< 3 MB), send as base64 in the request body — fast, no extra round trip.
  // For larger PDFs, upload to Supabase Storage first and pass a signed URL,
  // which bypasses Vercel's 4.5 MB request body limit.
  const SMALL_FILE_LIMIT = 3 * 1024 * 1024;

  let body;
  let tempPath = null;

  if (file.size <= SMALL_FILE_LIMIT) {
    // ── Small file path: base64 in body
    const base64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const result = r.result;
        const idx = result.indexOf(",");
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      r.onerror = () => reject(new Error("Could not read file"));
      r.readAsDataURL(file);
    });
    body = JSON.stringify({ pdfBase64: base64, prompt });
  } else {
    // ── Large file path: upload to Storage, send signed URL
    const user = await getCurrentUser();
    if (!user) {
      throw new Error("This PDF is too large (over 3 MB). Sign in to use cloud parsing for large files.");
    }
    tempPath = `${user.id}/_parse_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
    const { error: uploadErr } = await supabase.storage
      .from("documents")
      .upload(tempPath, file, { contentType: "application/pdf", upsert: true });
    if (uploadErr) throw new Error("Couldn't upload PDF for parsing: " + uploadErr.message);

    const { data: urlData, error: urlErr } = await supabase.storage
      .from("documents")
      .createSignedUrl(tempPath, 3600);
    if (urlErr) {
      try { await supabase.storage.from("documents").remove([tempPath]); } catch (e) {}
      throw new Error("Couldn't create signed URL: " + urlErr.message);
    }
    body = JSON.stringify({ pdfUrl: urlData.signedUrl, prompt });
  }

  try {
    // Calls our own serverless function at /api/parse-contract — the API key
    // lives on the server, never in the browser.
    const response = await fetch("/api/parse-contract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    if (!response.ok) {
      let msg = `Parsing service unavailable (${response.status})`;
      try { const j = await response.json(); if (j.error) msg = j.error; } catch (e) {}
      throw new Error(msg);
    }

    const data = await response.json();
    const text = (data.content || []).map(b => b.text || "").join("").trim();
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end < 0) throw new Error("Couldn't read document — fill in manually.");
    try { return JSON.parse(text.slice(start, end + 1)); }
    catch (e) { throw new Error("Document response wasn't valid JSON — fill in manually."); }
  } finally {
    // Always clean up the temp upload, success or failure
    if (tempPath) {
      try { await supabase.storage.from("documents").remove([tempPath]); }
      catch (e) { /* ignore cleanup failures */ }
    }
  }
}

const parseListingAgreement = (file) => parsePDF(file, LISTING_AGREEMENT_PROMPT);
const parsePurchaseContract  = (file) => parsePDF(file, PURCHASE_CONTRACT_PROMPT);

function applyListingAgreement(form, x) {
  const merged = JSON.parse(JSON.stringify(form));

  if (x.address) merged.address = x.address;
  if (x.city)    merged.city = x.city;
  if (x.state)   merged.state = x.state;
  if (x.zip)     merged.zip = x.zip;

  if (x.sellerName)  merged.sellerName  = x.sellerName;
  // Roll parsed seller phone/email into the unified contacts list
  if (x.sellerPhone || x.sellerEmail) {
    if (!Array.isArray(merged.sellerContactsList)) merged.sellerContactsList = [];
    merged.sellerContactsList.push({
      id: newId(), role: "Primary",
      name: x.sellerName || "",
      email: x.sellerEmail || "",
      phone: x.sellerPhone || "",
    });
  }

  if (x.listPrice) merged.listPrice = String(x.listPrice);
  // Also seed the purchase-price field with list price as a starting value
  if (x.listPrice && !merged.price) merged.price = String(x.listPrice);
  if (x.commissionPercent != null) merged.commission = String(x.commissionPercent);
  if (x.listingCommissionPercent != null) merged.listingCommission = String(x.listingCommissionPercent);
  if (x.buyingCommissionPercent != null) merged.buyingCommission = String(x.buyingCommissionPercent);

  if (x.includedItems) merged.includedItems = x.includedItems;
  if (x.specialTerms)  merged.notes = merged.notes
    ? `${merged.notes}\n\nListing terms: ${x.specialTerms}`
    : `Listing terms: ${x.specialTerms}`;

  // Listing milestones
  const setMilestone = (id, date) => {
    if (!date) return;
    const m = merged.milestones.find(m => m.id === id);
    if (m) m.date = date;
  };
  setMilestone("listDate", x.listDate);
  setMilestone("expirationDate", x.expirationDate);

  // Listing broker contact
  if (x.listingBroker) {
    const lb = merged.contacts.listingBroker;
    if (x.listingBroker.name)    lb.name = x.listingBroker.name;
    if (x.listingBroker.company) lb.company = x.listingBroker.company;
    if (x.listingBroker.phone)   lb.phone = x.listingBroker.phone;
    if (x.listingBroker.email)   lb.email = x.listingBroker.email;
  }

  return merged;
}

function applyPurchaseContract(form, x) {
  const merged = JSON.parse(JSON.stringify(form));

  if (x.address) merged.address = x.address;
  if (x.city) merged.city = x.city;
  if (x.state) merged.state = x.state;
  if (x.zip) merged.zip = x.zip;

  if (x.sellerName) merged.sellerName = x.sellerName;
  if (x.buyerName)  merged.buyerName  = x.buyerName;

  if (x.purchasePrice)      merged.price = String(x.purchasePrice);
  if (x.earnestMoneyAmount) merged.earnestMoney = String(x.earnestMoneyAmount);
  if (x.downPaymentAmount)  merged.downPayment = String(x.downPaymentAmount);
  if (x.closingCostsAmount) merged.closingCosts = String(x.closingCostsAmount);
  if (x.commissionPercent != null) merged.commission = String(x.commissionPercent);
  if (x.listingCommissionPercent != null) merged.listingCommission = String(x.listingCommissionPercent);
  if (x.buyingCommissionPercent != null) merged.buyingCommission = String(x.buyingCommissionPercent);
  if (x.financingType)      merged.financing = x.financingType;
  if (x.includedItems)      merged.includedItems = x.includedItems;

  if (x.mutualAcceptanceDate) merged.contractDate = x.mutualAcceptanceDate;
  if (x.closingDate)          merged.closingDate  = x.closingDate;

  // Contacts
  const copyContact = (src, dst) => {
    if (!src) return;
    if (src.name)    merged.contacts[dst].name    = src.name;
    if (src.company) merged.contacts[dst].company = src.company;
    if (src.phone)   merged.contacts[dst].phone   = src.phone;
    if (src.email)   merged.contacts[dst].email   = src.email;
  };
  copyContact(x.listingBroker, "listingBroker");
  copyContact(x.sellingBroker, "sellingBroker");
  copyContact(x.escrowOfficer, "escrow");
  copyContact(x.lender,        "lender");

  // Milestones
  const setMilestone = (id, date) => {
    if (!date) return;
    const m = merged.milestones.find(x => x.id === id);
    if (m) m.date = date;
  };
  const base = x.mutualAcceptanceDate;
  const close = x.closingDate;

  setMilestone("mutualAcceptance", base);
  setMilestone("closing", close);

  if (x.earnestMoneyDueDate) setMilestone("earnestMoney", x.earnestMoneyDueDate);
  else if (base && x.earnestMoneyDays != null) setMilestone("earnestMoney", computeDeadline(base, x.earnestMoneyDays));

  if (x.inspectionDate) setMilestone("inspection", x.inspectionDate);
  else if (base && x.inspectionDays != null) setMilestone("inspection", computeDeadline(base, x.inspectionDays));

  // Inspection Response has no fixed date (can happen any time within
  // the inspection contingency), so we don't compute or store one.
  if (base && x.titleReviewDays != null)        setMilestone("titleReview", computeDeadline(base, x.titleReviewDays));
  if (base && x.appraisalDays != null)          setMilestone("appraisal", computeDeadline(base, x.appraisalDays));
  if (base && x.financingContingencyDays != null) setMilestone("financingContingency", computeDeadline(base, x.financingContingencyDays));

  if (x.noticeToPerformDate) setMilestone("noticeToPerform", x.noticeToPerformDate);
  else if (base && x.noticeToPerformDays != null) setMilestone("noticeToPerform", computeDeadline(base, x.noticeToPerformDays));

  if (close) {
    const wt = x.finalWalkthroughDaysBeforeClose;
    // Walkthrough is BEFORE close — use plain calendar days backward, then roll
    // backward to keep it before closing if it lands on weekend/holiday.
    let walkthrough = addDays(close, -(wt != null ? wt : 1));
    while (walkthrough && !isBusinessDay(walkthrough)) {
      walkthrough = addDays(walkthrough, -1);
    }
    setMilestone("finalWalkthrough", walkthrough);
  }

  // Set standard septic/well inspection milestones if the AI found them.
  // These are now part of the default timeline, so no need to add as custom.
  if (x.wellInspectionDate)   setMilestone("wellInspection", x.wellInspectionDate);
  if (x.septicInspectionDate) setMilestone("septicInspection", x.septicInspectionDate);

  // Going from listing → pending: bump status if we just got a purchase contract
  // and the deal was previously just an active listing.
  if (merged.status === "active" && (x.mutualAcceptanceDate || x.purchasePrice)) {
    merged.status = "pending";
  }

  return merged;
}

// ────────────────────────────────────────────────────────────────────────────
// .ics Calendar export (universal — Google/Apple/Outlook all support import)
// ────────────────────────────────────────────────────────────────────────────
function generateICS(txn) {
  const esc = (s) => String(s)
    .replace(/\\/g, "\\\\")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\n/g, "\\n");
  const dateFmt = (iso) => iso.replace(/-/g, "");
  const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) + "Z";

  const contactsLine = CONTACT_ROLES
    .map(r => {
      const c = txn.contacts?.[r.key];
      if (!c || !c.name) return null;
      return `${r.label}: ${c.name}${c.phone ? ` (${c.phone})` : ""}`;
    })
    .filter(Boolean)
    .join("\\n");

  const baseDesc = [
    `Seller: ${txn.sellerName || "—"}`,
    `Buyer: ${txn.buyerName || "—"}`,
    `Price: ${fmtMoney(txn.price)}`,
    txn.financing ? `Financing: ${txn.financing}` : null,
    contactsLine ? `\\n${contactsLine}` : null,
  ].filter(Boolean).join("\\n");

  const events = [];
  txn.milestones.forEach(m => {
    if (!m.date) return;
    const dt = dateFmt(m.date);
    const endDt = dateFmt(addDays(m.date, 1));
    const summary = `${m.label} — ${txn.address || "Property"}`;
    const desc = m.notes
      ? `${m.notes}\\n\\n${baseDesc}`
      : baseDesc;
    const lead = m.reminderDays != null && m.reminderDays !== ""
      ? parseInt(m.reminderDays, 10)
      : DEFAULT_REMINDER_DAYS;
    const eventLines = [
      "BEGIN:VEVENT",
      `UID:${txn.id}-${m.id}@pipeline`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${dt}`,
      `DTEND;VALUE=DATE:${endDt}`,
      `SUMMARY:${esc(summary)}`,
      `DESCRIPTION:${esc(desc)}`,
    ];
    if (!isNaN(lead) && lead > 0) {
      eventLines.push(
        "BEGIN:VALARM",
        `TRIGGER:-P${lead}D`,
        "ACTION:DISPLAY",
        `DESCRIPTION:${esc(m.label + " in " + lead + " day" + (lead === 1 ? "" : "s"))}`,
        "END:VALARM",
      );
    }
    eventLines.push(
      "BEGIN:VALARM",
      "TRIGGER:-PT2H",
      "ACTION:DISPLAY",
      `DESCRIPTION:${esc(m.label + " in 2 hours")}`,
      "END:VALARM",
      "END:VEVENT",
    );
    events.push(eventLines.join("\r\n"));
  });

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Pipeline//Transaction Manager//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");
}

function downloadICS(txn) {
  const ics = generateICS(txn);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeName = (txn.address || "transaction").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 60);
  a.download = `${safeName || "transaction"}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ────────────────────────────────────────────────────────────────────────────
// Factory + Migration
// ────────────────────────────────────────────────────────────────────────────
function newTransaction(type) {
  return {
    id: `txn_${newId()}`,
    type,
    status: "active",
    address: "", city: "", state: "", zip: "",
    propertyWebsite: "",     // RE/MAX individual property landing page URL
    lotSize: "",             // Free-text lot size (e.g. "5 acres", "0.25 acre lot", "10,890 sqft")
    beds: "", baths: "", sqft: "",  // Residential specs — shown on branded graphics
    yearBuilt: "",
    sellerName: "",
    sellerContactsList: [],  // [{ id, role, name, email, phone }]
    buyerName: "",
    buyerContactsList: [],   // [{ id, role, name, email, phone }]
    listPrice: "", price: "", earnestMoney: "", downPayment: "", closingCosts: "",
    commission: "", listingCommission: "", buyingCommission: "",
    financing: "",
    includedItems: "",
    contractDate: "", closingDate: "",
    milestones: milestonesForType(type).map(m => ({
      id: m.id, label: m.label, date: "", complete: false, notes: "",
      custom: false, reminderDays: DEFAULT_REMINDER_DAYS,
      informational: !!m.informational,
      noDate: !!m.noDate,
      hint: m.hint || "",
    })),
    contacts: {
      listingBroker: { name: "", company: "", phone: "", email: "" },
      sellingBroker: { name: "", company: "", phone: "", email: "" },
      directorOfOps: { ...TEAM_DEFAULTS.directorOfOps },
      escrow:        { name: "", company: "", phone: "", email: "" },
      lender:        { name: "", company: "", phone: "", email: "" },
    },
    prelistChecklist: [],
    closingChecklist: [],
    documents: [],  // metadata only: { id, name, type, size, addedAt }
    clientPortal: { enabled: false, clients: [], visibleMilestones: [], clientNotes: "", showFinancials: true },
    notes: "",
    createdAt: new Date().toISOString(),
  };
}

// Migrate v1 transactions to v2 schema
function migrateV1(old) {
  const t = newTransaction(old.type || "listing");
  t.id = old.id || t.id;
  t.status = old.status || "active";
  t.address = old.address || "";
  t.city = old.city || ""; t.state = old.state || ""; t.zip = old.zip || "";
  t.price = old.price || "";
  t.contractDate = old.contractDate || "";
  t.listDate = old.listDate || "";
  t.notes = old.notes || "";
  // Old "clientName" maps to whichever party the agent represented
  if (old.type === "listing") {
    t.sellerName = old.clientName || ""; t.sellerEmail = old.clientEmail || ""; t.sellerPhone = old.clientPhone || "";
  } else {
    t.buyerName  = old.clientName || ""; t.buyerEmail  = old.clientEmail || ""; t.buyerPhone  = old.clientPhone || "";
  }
  // Map old milestones object → new array
  if (old.milestones) {
    Object.entries(old.milestones).forEach(([k, v]) => {
      const m = t.milestones.find(x => x.id === k);
      if (m && v) { m.date = v.date || ""; m.complete = !!v.complete; }
    });
    if (old.milestones.closing) {
      const m = t.milestones.find(x => x.id === "closing");
      if (m) t.closingDate = m.date;
    }
  }
  return t;
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers used by the cloud loader
// ────────────────────────────────────────────────────────────────────────────

// Ensures a transaction has the full current schema even if it was created
// before some field was added. Smart-merges milestones so old data picks up
// newly-added standard milestones without losing user customizations.
// ─── Contacts helpers ─────────────────────────────────────────────────
// New data model: sellerContactsList / buyerContactsList are arrays of
//   { id, role, name, email, phone }
// Legacy fields that get rolled into the list on load:
//   sellerEmail/Phone, sellerRepRole/Name, sellerContacts
//   (same for buyer*)
function migrateSideContacts(t, side) {
  const listKey = `${side}ContactsList`;
  const existing = t[listKey];
  if (Array.isArray(existing) && existing.length > 0) return existing;

  const list = [];
  // Legacy primary email/phone → one "Primary" contact (if either exists)
  if (t[`${side}Email`] || t[`${side}Phone`]) {
    list.push({
      id: newId(),
      role: "Primary",
      name: t[`${side}Name`] || "",
      email: t[`${side}Email`] || "",
      phone: t[`${side}Phone`] || "",
    });
  }
  // Legacy representative → one contact with that role
  if (t[`${side}RepName`]) {
    list.push({
      id: newId(),
      role: t[`${side}RepRole`] || "Representative",
      name: t[`${side}RepName`],
      email: "",
      phone: "",
    });
  }
  // Legacy additional contacts
  if (Array.isArray(t[`${side}Contacts`])) {
    for (const c of t[`${side}Contacts`]) {
      if (!c) continue;
      list.push({
        id: c.id || newId(),
        role: c.role || "Primary",
        name: c.name || "",
        email: c.email || "",
        phone: c.phone || "",
      });
    }
  }
  return list;
}

// Return the first contact in the list (used for things that need a single
// email or phone — like the "Email client" button or email templates).
function getPrimaryContact(txn, side) {
  const list = txn[`${side}ContactsList`];
  if (Array.isArray(list) && list.length > 0) return list[0];
  return { role: "", name: "", email: "", phone: "" };
}

function ensureTxnSchema(t) {
  const base = newTransaction(t.type || "listing");
  const existingMilestones = t.milestones || [];

  // Build the standard milestone list, merging existing data by id.
  // If a NEW standard milestone (like septic/well) has a matching custom
  // one by label (from a prior AI parse), copy that custom's data over
  // and mark the custom for removal.
  const customIdsToRemove = new Set();
  const baseStandards = base.milestones.map(bm => {
    const byId = existingMilestones.find(em => em.id === bm.id);
    if (byId) {
      return { ...bm, ...byId, reminderDays: byId.reminderDays ?? DEFAULT_REMINDER_DAYS };
    }
    // Try to find a legacy custom milestone matching by label
    const byLabel = existingMilestones.find(em => em.custom && em.label.toLowerCase() === bm.label.toLowerCase());
    if (byLabel) {
      customIdsToRemove.add(byLabel.id);
      return { ...bm, date: byLabel.date || "", complete: !!byLabel.complete, notes: byLabel.notes || "", reminderDays: byLabel.reminderDays ?? DEFAULT_REMINDER_DAYS };
    }
    return bm;
  });
  const customs = existingMilestones
    .filter(em => em.custom && !customIdsToRemove.has(em.id))
    .map(em => ({ ...em, reminderDays: em.reminderDays ?? DEFAULT_REMINDER_DAYS }));
  if (t.listDate) {
    const listMs = baseStandards.find(m => m.id === "listDate");
    if (listMs && !listMs.date) listMs.date = t.listDate;
  }
  return {
    ...base,
    ...t,
    milestones: [...baseStandards, ...customs],
    contacts: { ...base.contacts, ...(t.contacts || {}) },
    // Migrate legacy per-side contact fields into the unified list
    sellerContactsList: migrateSideContacts(t, "seller"),
    buyerContactsList:  migrateSideContacts(t, "buyer"),
  };
}

// Reloads a table from Supabase — used by realtime subscriptions
async function reloadTable(tableName, setter, applyEnsure) {
  try {
    const data = await loadAll(tableName);
    setter(applyEnsure ? data.map(ensureTxnSchema) : data);
  } catch (e) {
    console.error("Realtime reload failed:", e);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// AUTH SCREEN — sign in / sign up / password reset
// ════════════════════════════════════════════════════════════════════════════
function AuthScreen({ onAuthed }) {
  const [mode, setMode] = useState("signin"); // "signin" | "signup" | "reset"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const submit = async (e) => {
    e?.preventDefault();
    setError(""); setMessage("");
    if (!email.trim()) { setError("Email is required."); return; }
    if (mode !== "reset" && !password) { setError("Password is required."); return; }
    if (mode === "signup" && password.length < 8) { setError("Password must be at least 8 characters."); return; }

    setWorking(true);
    try {
      if (mode === "signin") {
        const { user } = await signIn(email.trim(), password);
        onAuthed(user);
      } else if (mode === "signup") {
        const { user } = await signUp(email.trim(), password);
        if (user) {
          setMessage("Account created! Check your email to confirm, then sign in.");
          setMode("signin");
        } else {
          setMessage("Check your email for a confirmation link.");
        }
      } else if (mode === "reset") {
        await resetPassword(email.trim());
        setMessage("If that email exists, a reset link has been sent.");
        setMode("signin");
      }
    } catch (e) {
      setError(e.message || "Something went wrong.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <div style={styles.app}><Style />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh", padding: 20 }}>
        <div style={{ maxWidth: 420, width: "100%" }}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ ...styles.eyebrow, marginBottom: 8 }}>The Jesse Cope Team</div>
            <h1 style={{ ...styles.title, fontSize: 36 }}>Pipeline</h1>
          </div>
          <form onSubmit={submit} style={{ background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 14, padding: 28 }}>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, fontWeight: 500, marginBottom: 6 }}>
              {mode === "signin" && "Sign in"}
              {mode === "signup" && "Create account"}
              {mode === "reset" && "Reset password"}
            </div>
            <div style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 20 }}>
              {mode === "signin" && "Welcome back."}
              {mode === "signup" && "Create the one shared team account."}
              {mode === "reset" && "Enter your email — we'll send a reset link."}
            </div>

            {error && (
              <div style={{ padding: "10px 14px", background: "rgba(196, 96, 47, 0.1)", border: "1px solid var(--accent-soft)", borderRadius: 8, color: "var(--accent)", fontSize: 13, marginBottom: 16 }}>
                {error}
              </div>
            )}
            {message && (
              <div style={{ padding: "10px 14px", background: "rgba(123, 154, 90, 0.1)", border: "1px solid rgba(123, 154, 90, 0.3)", borderRadius: 8, color: "#5a7a3a", fontSize: 13, marginBottom: 16 }}>
                {message}
              </div>
            )}

            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                style={styles.input} autoComplete="email" autoFocus />
            </Field>

            {mode !== "reset" && (
              <Field label="Password">
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                  style={styles.input}
                  autoComplete={mode === "signup" ? "new-password" : "current-password"} />
              </Field>
            )}

            <button type="submit" disabled={working}
              style={{ ...styles.btn, ...styles.btnPrimary, width: "100%", padding: "12px", marginTop: 16, opacity: working ? 0.6 : 1, justifyContent: "center" }}>
              {working ? <Loader2 size={16} className="spin" /> : null}
              {mode === "signin" && "Sign in"}
              {mode === "signup" && "Create account"}
              {mode === "reset" && "Send reset link"}
            </button>

            <div style={{ marginTop: 20, fontSize: 12, color: "var(--ink-soft)", textAlign: "center", display: "flex", flexDirection: "column", gap: 6 }}>
              {mode === "signin" && (
                <>
                  <button type="button" onClick={() => { setMode("signup"); setError(""); setMessage(""); }}
                    style={{ background: "transparent", border: "none", color: "var(--accent)", cursor: "pointer", padding: 0, fontSize: 12 }}>
                    Need an account? Create one
                  </button>
                  <button type="button" onClick={() => { setMode("reset"); setError(""); setMessage(""); }}
                    style={{ background: "transparent", border: "none", color: "var(--ink-soft)", cursor: "pointer", padding: 0, fontSize: 12, textDecoration: "underline" }}>
                    Forgot password
                  </button>
                </>
              )}
              {(mode === "signup" || mode === "reset") && (
                <button type="button" onClick={() => { setMode("signin"); setError(""); setMessage(""); }}
                  style={{ background: "transparent", border: "none", color: "var(--accent)", cursor: "pointer", padding: 0, fontSize: 12 }}>
                  Back to sign in
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// MIGRATION MODAL — one-click upload of local data to the cloud
// ════════════════════════════════════════════════════════════════════════════
function MigrationModal({ onClose, onComplete }) {
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [counts, setCounts] = useState({ txns: 0, fl: 0, fb: 0, vds: 0 });

  // Count local data on mount
  useEffect(() => {
    const c = { txns: 0, fl: 0, fb: 0, vds: 0 };
    try { const v = localStorage.getItem(STORAGE_KEY); if (v) c.txns = JSON.parse(v).length; } catch (e) {}
    try { const v = localStorage.getItem(FUTURE_LISTINGS_KEY); if (v) c.fl = JSON.parse(v).length; } catch (e) {}
    try { const v = localStorage.getItem(FUTURE_BUYERS_KEY); if (v) c.fb = JSON.parse(v).length; } catch (e) {}
    try { const v = localStorage.getItem(VENDORS_KEY); if (v) c.vds = JSON.parse(v).length; } catch (e) {}
    setCounts(c);
  }, []);

  const totalCount = counts.txns + counts.fl + counts.fb + counts.vds;

  const migrate = async () => {
    setWorking(true); setError("");
    try {
      // Transactions
      const txns = (() => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); } catch (e) { return []; } })();
      for (let i = 0; i < txns.length; i++) {
        setProgress(`Uploading transaction ${i + 1} of ${txns.length}…`);
        await upsert("transactions", txns[i]);
      }
      const fls = (() => { try { return JSON.parse(localStorage.getItem(FUTURE_LISTINGS_KEY) || "[]"); } catch (e) { return []; } })();
      for (let i = 0; i < fls.length; i++) {
        setProgress(`Uploading future listing ${i + 1} of ${fls.length}…`);
        await upsert("future_listings", fls[i]);
      }
      const fbs = (() => { try { return JSON.parse(localStorage.getItem(FUTURE_BUYERS_KEY) || "[]"); } catch (e) { return []; } })();
      for (let i = 0; i < fbs.length; i++) {
        setProgress(`Uploading future buyer ${i + 1} of ${fbs.length}…`);
        await upsert("future_buyers", fbs[i]);
      }
      const vds = (() => { try { return JSON.parse(localStorage.getItem(VENDORS_KEY) || "[]"); } catch (e) { return []; } })();
      for (let i = 0; i < vds.length; i++) {
        setProgress(`Uploading vendor ${i + 1} of ${vds.length}…`);
        await upsert("vendors", vds[i]);
      }
      setProgress("Done!");
      setDone(true);
      onComplete();
    } catch (e) {
      setError("Migration failed: " + e.message + ". Your local data is still safe — try again.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <div style={styles.modalBackdrop} onClick={!working ? onClose : undefined}>
      <div style={{ ...styles.modal, maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Cloud Migration</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>Move local data to cloud</div>
          </div>
          {!working && <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>}
        </div>
        <div style={styles.modalBody}>
          {totalCount === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--ink-soft)" }}>
              No local data to migrate.
            </div>
          ) : !done ? (
            <>
              <p style={{ fontSize: 14, color: "var(--ink)", lineHeight: 1.6, marginBottom: 16 }}>
                You have data saved locally on this device. Click below to upload it to the cloud.
                Your local copy will stay intact as a backup.
              </p>
              <div style={{ background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 10, padding: 16, marginBottom: 16 }}>
                <div style={{ fontSize: 12, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 600, marginBottom: 8 }}>What will be migrated</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 13 }}>
                  <div>Transactions: <strong>{counts.txns}</strong></div>
                  <div>Future Listings: <strong>{counts.fl}</strong></div>
                  <div>Future Buyers: <strong>{counts.fb}</strong></div>
                  <div>Vendors: <strong>{counts.vds}</strong></div>
                </div>
              </div>
              {error && (
                <div style={{ padding: "10px 14px", background: "rgba(196, 96, 47, 0.1)", border: "1px solid var(--accent-soft)", borderRadius: 8, color: "var(--accent)", fontSize: 13, marginBottom: 16 }}>
                  {error}
                </div>
              )}
              {working && (
                <div style={{ padding: "10px 14px", background: "rgba(196, 96, 47, 0.05)", borderRadius: 8, fontSize: 13, color: "var(--ink-soft)", marginBottom: 16, display: "flex", alignItems: "center", gap: 8 }}>
                  <Loader2 size={14} className="spin" /> {progress}
                </div>
              )}
            </>
          ) : (
            <div style={{ padding: 20, textAlign: "center" }}>
              <CheckCircle2 size={48} style={{ color: "var(--accent)", marginBottom: 12 }} />
              <div style={{ fontFamily: "var(--font-display)", fontSize: 22, marginBottom: 6 }}>Migration complete</div>
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>
                Your data is now in the cloud and will sync across devices.
                Your local copy is still safe as a backup.
              </p>
            </div>
          )}
        </div>
        <div style={styles.modalFooter}>
          <div style={{ flex: 1 }} />
          {totalCount > 0 && !done && (
            <button onClick={migrate} disabled={working}
              style={{ ...styles.btn, ...styles.btnPrimary, opacity: working ? 0.6 : 1 }}>
              {working ? <><Loader2 size={14} className="spin" /> Migrating…</> : <><Upload size={14} /> Migrate {totalCount} items</>}
            </button>
          )}
          {(done || totalCount === 0) && (
            <button onClick={onClose} style={{ ...styles.btn, ...styles.btnPrimary }}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// MAIN APP
// ════════════════════════════════════════════════════════════════════════════
export default function App() {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);

  // ── Portal route detection ──────────────────────────────────────────────
  // If the URL is /portal/{token} (path-based, requires SPA rewrites in
  // Vercel) OR /#/portal/{token} (hash-based, works everywhere without
  // server config), render the public ClientPortalView instead of the
  // broker app. Hash-based is the more reliable form because hashes
  // never reach the server.
  const portalToken = useMemo(() => {
    if (typeof window === "undefined") return null;
    const path = window.location.pathname;
    const hash = window.location.hash || "";
    const pathMatch = path.match(/^\/portal\/([A-Za-z0-9_-]+)\/?$/);
    if (pathMatch) return pathMatch[1];
    const hashMatch = hash.match(/^#\/portal\/([A-Za-z0-9_-]+)\/?$/);
    if (hashMatch) return hashMatch[1];
    return null;
  }, []);
  if (portalToken) {
    return <ClientPortalView token={portalToken} />;
  }

  useEffect(() => {
    if (!supabaseConfigured) {
      // Local-only mode (no Supabase env vars set yet)
      setAuthChecking(false);
      return;
    }
    (async () => {
      const u = await getCurrentUser();
      setUser(u);
      setAuthChecking(false);
    })();
    const unsub = onAuthChange((session) => {
      setUser(session?.user || null);
    });
    return unsub;
  }, []);

  if (authChecking) {
    return (
      <div style={styles.app}><Style />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh" }}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--ink-soft)" }}>
            Loading…
          </div>
        </div>
      </div>
    );
  }

  // If Supabase is configured but user isn't signed in, show login.
  if (supabaseConfigured && !user) {
    return <AuthScreen onAuthed={(u) => setUser(u)} />;
  }

  return <MainApp user={user} />;
}

function MainApp({ user }) {
  const [transactions, setTransactions] = useState([]);
  const [futureListings, setFutureListings] = useState([]);
  const [futureBuyers, setFutureBuyers] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [todoLists, setTodoLists] = useState([]);
  // appSettings holds user-level config (notes, calendar events, links,
  // habits, layout, templates) — stored as one JSON blob in user_settings
  // and consulted only in cloud mode. In local mode each widget falls back
  // to its localStorage key.
  const [appSettings, setAppSettings] = useState({});
  // Timestamp of our last local settings write. We use this to suppress the
  // Supabase realtime echo of our own writes, which otherwise races with
  // optimistic UI updates (e.g. Quick Launch edits reverting mid-edit).
  const lastSettingsWriteRef = useRef(0);
  // Promise chain that serializes cloud settings saves. Two rapid-fire
  // updateSetting calls used to race — both would set state via their own
  // functional setter (so the SECOND write did see the first's state), but
  // the two saveSettings() HTTP calls could still land at Supabase in the
  // wrong order, so a stale blob would overwrite the newer one. Chaining
  // the writes keeps them in call order.
  const settingsWriteChainRef = useRef(Promise.resolve());
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("home");
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);
  const [search, setSearch] = useState("");
  const [showQuickAdd, setShowQuickAdd] = useState(false);

  // Mobile menu state — replaces the horizontal tab bar with a hamburger
  // drawer on phone-sized screens (< 768px wide).
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined" && window.innerWidth < 768
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showTemplateEditor, setShowTemplateEditor] = useState(null);
  const [showMigration, setShowMigration] = useState(false);
  const [syncStatus, setSyncStatus] = useState("idle"); // "idle" | "syncing" | "error"

  const isCloud = supabaseConfigured && !!user;

  // Cmd+K / Ctrl+K opens global search
  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setShowGlobalSearch(true);
      }
      if (e.key === "Escape") {
        setShowGlobalSearch(false);
        setShowQuickAdd(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Load data — from Supabase if signed in, otherwise from localStorage
  useEffect(() => {
    (async () => {
      try {
        if (isCloud) {
          // ── Cloud mode: load everything from Supabase in parallel
          const [txns, fl, fb, vds, tl, st] = await Promise.all([
            loadAll("transactions"),
            loadAll("future_listings"),
            loadAll("future_buyers"),
            loadAll("vendors"),
            loadAll("todo_lists"),
            loadSettings(),
          ]);
          const ensured = txns.map(t => ensureTxnSchema(t));
          setTransactions(ensured);
          setFutureListings(fl);
          setFutureBuyers(fb);
          setVendors(vds);
          setTodoLists(tl);
          // Merge in anything from the local shadow that the cloud doesn't
          // have (lost save, slow write, another tab clobbered it, etc.).
          // For array fields (home_links, calendar_events, habits...) we
          // union by a stable key so no entry gets silently dropped. For
          // other fields the cloud wins when it has a value; otherwise we
          // fall back to the shadow.
          const cloud = st || {};
          let shadow = {};
          try {
            const raw = localStorage.getItem(SETTINGS_SHADOW_KEY);
            if (raw) shadow = JSON.parse(raw) || {};
          } catch (e) {}
          const merged = rescueMergeSettings(cloud, shadow);
          setAppSettings(merged);
          // If the merge actually added anything the cloud was missing,
          // write it back so we're not permanently depending on the shadow.
          try {
            if (JSON.stringify(merged) !== JSON.stringify(cloud)) {
              lastSettingsWriteRef.current = Date.now();
              settingsWriteChainRef.current = settingsWriteChainRef.current
                .catch(() => {})
                .then(async () => {
                  try { await saveSettings(merged); }
                  catch (e) { console.error("Rescue-merge save failed:", e); }
                  lastSettingsWriteRef.current = Date.now();
                });
            }
          } catch (e) {}
        } else {
          // ── Local mode: original localStorage path
          let raw = null;
          try {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) raw = JSON.parse(stored);
          } catch (e) { /* no v2 data */ }

          if (!raw) {
            try {
              const old = localStorage.getItem(LEGACY_KEY);
              if (old) {
                const oldData = JSON.parse(old);
                raw = oldData.map(migrateV1);
                localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));
              }
            } catch (e) { /* no v1 data either */ }
          }

          if (raw) {
            const ensured = raw.map(t => ensureTxnSchema(t));
            setTransactions(ensured);
          }
        }
      } catch (e) {
        console.error("Load failed:", e);
        alert("Couldn't load your data. " + (e.message || ""));
      } finally {
        setLoading(false);
      }
    })();
  }, [isCloud]);

  // Realtime subscriptions — keep state in sync if data changes from another device
  useEffect(() => {
    if (!isCloud) return;
    const handlers = [
      subscribeToTable("transactions", () => reloadTable("transactions", setTransactions, true)),
      subscribeToTable("future_listings", () => reloadTable("future_listings", setFutureListings, false)),
      subscribeToTable("future_buyers", () => reloadTable("future_buyers", setFutureBuyers, false)),
      subscribeToTable("vendors", () => reloadTable("vendors", setVendors, false)),
      subscribeToTable("todo_lists", () => reloadTable("todo_lists", setTodoLists, false)),
      // user_settings is a single-row table per user — just reload on any change
      subscribeToTable("user_settings", async () => {
        // Suppress echoes of our own writes — if we wrote in the last 10
        // seconds, skip the realtime reload. The cloud already has our
        // value; reloading can race against a slow replica and overwrite
        // optimistic UI updates mid-edit (Quick Launch disappearing bug).
        // Also skip when the fetched settings blob is empty but we have a
        // non-empty one — that almost always means a transient read against
        // an empty replica, not a real user_settings wipe.
        if (Date.now() - lastSettingsWriteRef.current < 10000) return;
        try {
          const fresh = await loadSettings();
          setAppSettings(prev => {
            const isEmpty = !fresh || Object.keys(fresh).length === 0;
            const haveLocal = prev && Object.keys(prev).length > 0;
            if (isEmpty && haveLocal) return prev; // don't wipe over empty fetch
            return fresh || {};
          });
        } catch (e) { console.error("Reload settings failed:", e); }
      }),
    ];
    return () => handlers.forEach(unsub => unsub && unsub());
  }, [isCloud]);

  // Persist — cloud upsert or localStorage write
  const persist = async (next) => {
    setTransactions(next);
    if (!isCloud) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
      catch (e) { console.error("Save failed:", e); }
    }
  };

  // Update a single setting key. Four layers of defense against lost edits:
  //   (1) Functional setAppSettings so the save blob reflects CURRENT state
  //       even if a realtime echo bumped state between keystrokes.
  //   (2) Chained promises so concurrent saves can't arrive at Supabase in
  //       the wrong order and last-write-wins the stale one.
  //   (3) Shadow write to localStorage every time — survives tab close,
  //       offline, Supabase hiccup. On next load we merge with cloud so a
  //       slow write that didn't persist can't silently drop the user's
  //       addition.
  //   (4) Suppression window around the realtime echo (set to Date.now()
  //       before AND after the save) so our own echo doesn't trigger a
  //       reload that reads a replica that hasn't caught up.
  const updateSetting = async (key, value) => {
    let snapshot;
    setAppSettings(prev => {
      snapshot = { ...(prev || {}), [key]: value };
      return snapshot;
    });
    // (3) Shadow-write to localStorage immediately so a crash/close/network
    // failure can't lose the value. SETTINGS_SHADOW_KEY is read on next load.
    try { localStorage.setItem(SETTINGS_SHADOW_KEY, JSON.stringify(snapshot)); } catch (e) {}
    if (isCloud) {
      lastSettingsWriteRef.current = Date.now(); // (4) pre-save suppression mark
      // (2) Serialize this save behind any in-flight ones. Each call returns
      // the promise it added to the chain, so callers can still await.
      const next = settingsWriteChainRef.current
        .catch(() => {}) // one failure doesn't break the chain
        .then(async () => {
          try { await saveSettings(snapshot); }
          catch (e) { console.error(`Save setting ${key} failed:`, e); }
          lastSettingsWriteRef.current = Date.now(); // (4) post-save mark
        });
      settingsWriteChainRef.current = next;
      return next;
    }
  };

  // Mirror cloud settings to localStorage so synchronous loaders elsewhere
  // (loadPrelistTemplates, loadClosingTemplate, etc.) still work without
  // having to be refactored to async.
  useEffect(() => {
    if (!isCloud || !appSettings) return;
    try {
      if (appSettings.prelist_templates) {
        localStorage.setItem(PRELIST_TEMPLATES_KEY, JSON.stringify(appSettings.prelist_templates));
      }
      if (appSettings.closing_template) {
        localStorage.setItem(CLOSING_TEMPLATE_KEY, JSON.stringify(appSettings.closing_template));
      }
    } catch (e) {}
  }, [isCloud, appSettings]);

  const handleSave = async (txn) => {
    // Auto-apply closing template when status changes to closed and checklist is empty
    let finalTxn = txn;
    if (txn.status === "closed" && (!txn.closingChecklist || txn.closingChecklist.length === 0)) {
      const template = loadClosingTemplate();
      finalTxn = {
        ...txn,
        closingChecklist: template.items.map(text => ({ id: newId(), text, done: false })),
      };
    }

    if (isCloud) {
      try {
        setSyncStatus("syncing");
        const saved = await upsert("transactions", finalTxn);
        const exists = transactions.find(t => t.id === finalTxn.id);
        const next = exists
          ? transactions.map(t => t.id === finalTxn.id ? saved : t)
          : [...transactions, saved];
        setTransactions(next);
        setSyncStatus("idle");
        setEditing(null);
        if (detail && detail.id === finalTxn.id) setDetail(saved);
      } catch (e) {
        setSyncStatus("error");
        alert("Save failed: " + e.message);
      }
    } else {
      const exists = transactions.find(t => t.id === finalTxn.id);
      const next = exists
        ? transactions.map(t => t.id === finalTxn.id ? finalTxn : t)
        : [...transactions, finalTxn];
      persist(next);
      setEditing(null);
      if (detail && detail.id === finalTxn.id) setDetail(finalTxn);
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Delete this transaction? This cannot be undone.")) return;
    if (isCloud) {
      try {
        setSyncStatus("syncing");
        await remove("transactions", id);
        setTransactions(transactions.filter(t => t.id !== id));
        setSyncStatus("idle");
      } catch (e) {
        setSyncStatus("error");
        alert("Delete failed: " + e.message);
        return;
      }
    } else {
      persist(transactions.filter(t => t.id !== id));
    }
    setDetail(null); setEditing(null);
  };

  const filtered = useMemo(() => {
    let list = transactions;
    if (view === "listings") list = list.filter(t => isActiveStage(t));
    if (view === "buyers")   list = list.filter(t => isPendingStage(t));
    if (view === "closed")   list = list.filter(t => isClosedStage(t));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(t =>
        (t.address || "").toLowerCase().includes(q) ||
        (t.sellerName || "").toLowerCase().includes(q) ||
        (t.buyerName  || "").toLowerCase().includes(q) ||
        (t.city || "").toLowerCase().includes(q)
      );
    }
    // Sort alphabetically by address for the transaction tabs
    if (view === "listings" || view === "buyers" || view === "closed") {
      list = list.slice().sort((a, b) => (a.address || "").localeCompare(b.address || ""));
    }
    return list;
  }, [transactions, view, search]);

  const stats = useMemo(() => {
    const active = transactions.filter(t => t.status !== "closed" && t.status !== "fellThrough");
    const listings = active.filter(t => t.type === "listing");
    const buyers   = active.filter(t => t.type === "buyer");
    const totalVolume = active.reduce((s, t) => s + (parseFloat(t.price) || 0), 0);
    const estCommission = active.reduce((s, t) => {
      const price = parseFloat(t.price) || 0;
      // Use the appropriate side based on which side this agent is on.
      // Falls back to legacy single `commission` field for older data.
      const sideField = t.type === "listing" ? t.listingCommission : t.buyingCommission;
      const pct = parseFloat(sideField || t.commission) || 0;
      return s + (price * pct / 100);
    }, 0);

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const upcoming = [];
    active.forEach(t => {
      t.milestones.forEach(m => {
        if (m.date && !m.complete) {
          const days = daysUntil(m.date);
          if (days !== null && days >= -3 && days <= 30) {
            upcoming.push({ txn: t, milestone: m, days });
          }
        }
      });
    });
    upcoming.sort((a, b) => a.days - b.days);
    return { active: active.length, listings: listings.length, buyers: buyers.length, totalVolume, estCommission, upcoming };
  }, [transactions]);

  if (loading) {
    return (
      <div style={styles.app}><Style />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh" }}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--ink-soft)" }}>
            Loading your transactions…
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.app}>
      <Style />
      <header style={styles.header}>
        <div style={styles.headerInner}>
          <div>
            <div style={styles.eyebrow}>The Jesse Cope Team</div>
            <h1 style={styles.title}>Home Base</h1>
          </div>
          <div style={styles.headerActions}>
            {isCloud && (
              <>
                <div style={{ fontSize: 11, color: "var(--ink-soft)", display: "flex", alignItems: "center", gap: 6, marginRight: 6 }} title={user.email}>
                  <div style={{ width: 6, height: 6, borderRadius: "50%", background: syncStatus === "error" ? "#c0392b" : syncStatus === "syncing" ? "#e67e22" : "#7b9a5a" }} />
                  {syncStatus === "syncing" ? "Syncing…" : syncStatus === "error" ? "Sync error" : "Synced"}
                </div>
                <button onClick={() => setShowMigration(true)} style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 12px", fontSize: 12 }} title="Migrate local data to cloud">
                  <Upload size={12} /> Migrate
                </button>
                <button onClick={async () => { if (confirm("Sign out?")) { await signOut(); window.location.reload(); } }}
                  style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 12px", fontSize: 12 }} title="Sign out">
                  <LogOut size={12} />
                </button>
              </>
            )}
            <button onClick={() => setShowTemplateEditor("prelist")} style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 12px", fontSize: 12 }} title="Edit pre-listing checklist templates">
              📋 Templates
            </button>
            <button onClick={() => setEditing(newTransaction("listing"))} style={{ ...styles.btn, ...styles.btnGhost }}>
              <Plus size={14} /> New Listing
            </button>
            <button onClick={() => setEditing(newTransaction("buyer"))} style={{ ...styles.btn, ...styles.btnPrimary }}>
              <Plus size={14} /> New Buyer
            </button>
          </div>
        </div>
        {(() => {
          // Tab definitions shared between desktop nav and mobile drawer
          const tabs = [
            { id: "home",           label: "Home",                 icon: Sparkles },
            { id: "todos",          label: "To-Dos",               icon: CheckCircle2 },
            { id: "dashboard",      label: "Pipeline",             icon: TrendingUp },
            { id: "futureListings", label: "Future Listings",      icon: Home },
            { id: "listings",       label: "Active Transactions",  icon: Briefcase },
            { id: "buyers",         label: "Pending Transactions", icon: Users },
            { id: "closed",         label: "Closed Transactions",  icon: CheckCircle2 },
            { id: "futureBuyers",   label: "Future Buyers",        icon: UserCircle2 },
            { id: "vendors",        label: "Vendors",              icon: Package },
            { id: "social",         label: "Social Media",         icon: Send },
          ];

          // Count badge for a given tab (returns null if no badge)
          const countBadge = (tabId) => {
            if (tabId === "listings") return <span style={styles.tabCount}>{transactions.filter(t => isActiveStage(t)).length}</span>;
            if (tabId === "buyers")   return <span style={styles.tabCount}>{transactions.filter(t => isPendingStage(t)).length}</span>;
            if (tabId === "closed")   return <span style={styles.tabCount}>{transactions.filter(t => isClosedStage(t)).length}</span>;
            if (tabId === "futureListings") return isCloud ? (futureListings.length > 0 ? <span style={styles.tabCount}>{futureListings.length}</span> : null) : <FutureListingCountBadge />;
            if (tabId === "futureBuyers")   return isCloud ? (futureBuyers.length > 0 ? <span style={styles.tabCount}>{futureBuyers.length}</span> : null) : <FutureBuyerCountBadge />;
            if (tabId === "vendors") return isCloud ? (vendors.length > 0 ? <span style={styles.tabCount}>{vendors.length}</span> : null) : <VendorCountBadge />;
            return null;
          };

          const currentTab = tabs.find(t => t.id === view) || tabs[0];

          if (isMobile) {
            // Mobile: hamburger button that toggles a vertical drawer
            return (
              <>
                <button
                  onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    width: "100%",
                    padding: "12px 16px",
                    background: "var(--paper-soft)",
                    border: "none",
                    borderTop: "1px solid var(--ink-line)",
                    borderBottom: "1px solid var(--ink-line)",
                    color: "var(--ink)",
                    cursor: "pointer",
                    fontSize: 14,
                    fontWeight: 600,
                    fontFamily: "var(--font-body)",
                  }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <currentTab.icon size={16} />
                    {currentTab.label}
                    {countBadge(currentTab.id)}
                  </span>
                  <Menu size={18} />
                </button>
                {mobileMenuOpen && (
                  <div style={{
                    position: "fixed",
                    inset: 0,
                    background: "rgba(0,0,0,0.5)",
                    zIndex: 100,
                  }} onClick={() => setMobileMenuOpen(false)}>
                    <div style={{
                      position: "absolute",
                      top: 0, right: 0, bottom: 0,
                      width: "min(280px, 80vw)",
                      background: "var(--paper)",
                      borderLeft: "1px solid var(--ink-line)",
                      overflowY: "auto",
                      boxShadow: "-4px 0 16px rgba(0,0,0,0.15)",
                    }} onClick={(e) => e.stopPropagation()}>
                      <div style={{
                        padding: "16px 18px",
                        borderBottom: "1px solid var(--ink-line)",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}>
                        <div style={{ fontSize: 12, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.1em" }}>Menu</div>
                        <button onClick={() => setMobileMenuOpen(false)} style={styles.iconBtn}><X size={18} /></button>
                      </div>
                      {tabs.map(tab => {
                        const Icon = tab.icon;
                        const active = view === tab.id;
                        return (
                          <button
                            key={tab.id}
                            onClick={() => { setView(tab.id); setMobileMenuOpen(false); }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 12,
                              width: "100%",
                              padding: "14px 18px",
                              background: active ? "var(--paper-soft)" : "transparent",
                              border: "none",
                              borderLeft: active ? "3px solid var(--accent)" : "3px solid transparent",
                              color: active ? "var(--ink)" : "var(--ink-soft)",
                              cursor: "pointer",
                              fontSize: 14,
                              fontWeight: active ? 600 : 400,
                              fontFamily: "var(--font-body)",
                              textAlign: "left",
                            }}>
                            <Icon size={16} />
                            <span style={{ flex: 1 }}>{tab.label}</span>
                            {countBadge(tab.id)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            );
          }

          // Desktop: original horizontal tab bar
          return (
            <nav style={styles.nav}>
              {tabs.map(tab => {
                const Icon = tab.icon;
                const active = view === tab.id;
                return (
                  <button key={tab.id} onClick={() => setView(tab.id)} style={{ ...styles.navTab, ...(active ? styles.navTabActive : {}) }}>
                    <Icon size={14} />
                    {tab.label}
                    {countBadge(tab.id)}
                  </button>
                );
              })}
            </nav>
          );
        })()}
      </header>

      <main style={styles.main}>
        {view === "home" ? (
          <HomeBase
            transactions={transactions}
            stats={stats}
            futureListings={futureListings}
            futureBuyers={futureBuyers}
            vendors={vendors}
            todoLists={todoLists}
            onTodoListsCloudSave={async (list) => { await upsert("todo_lists", list); }}
            appSettings={appSettings}
            updateSetting={updateSetting}
            isCloud={isCloud}
            onOpen={setDetail}
            onNewListing={() => setEditing(newTransaction("listing"))}
            onNewBuyer={() => setEditing(newTransaction("buyer"))}
            onGoToPipeline={() => setView("dashboard")}
            onGoToView={setView}
          />
        ) : view === "todos" ? (
          <TodosTab
            isCloud={isCloud}
            cloudItems={todoLists}
            onCloudSave={async (list) => { await upsert("todo_lists", list); }}
            onCloudRemove={async (id) => { await remove("todo_lists", id); }}
          />
        ) : view === "dashboard" ? (
          <Dashboard stats={stats} transactions={transactions.filter(t => !isClosedStage(t))} onOpen={setDetail} onUpdate={handleSave} />
        ) : view === "futureListings" ? (
          <FutureListings
            onConvertToListing={(prefill) => setEditing({ ...newTransaction("listing"), ...prefill })}
            isCloud={isCloud}
            cloudItems={futureListings}
            onCloudSave={async (item) => {
              try {
                const saved = await upsert("future_listings", item);
                const exists = futureListings.find(i => i.id === item.id);
                setFutureListings(exists ? futureListings.map(i => i.id === item.id ? saved : i) : [...futureListings, saved]);
              } catch (e) { alert("Save failed: " + e.message); }
            }}
            onCloudRemove={async (id) => {
              try {
                await remove("future_listings", id);
                setFutureListings(futureListings.filter(i => i.id !== id));
              } catch (e) { alert("Delete failed: " + e.message); }
            }}
          />
        ) : view === "futureBuyers" ? (
          <FutureBuyers
            onConvertToBuyer={(prefill) => setEditing({ ...newTransaction("buyer"), ...prefill })}
            isCloud={isCloud}
            cloudItems={futureBuyers}
            onCloudSave={async (item) => {
              try {
                const saved = await upsert("future_buyers", item);
                const exists = futureBuyers.find(i => i.id === item.id);
                setFutureBuyers(exists ? futureBuyers.map(i => i.id === item.id ? saved : i) : [...futureBuyers, saved]);
              } catch (e) { alert("Save failed: " + e.message); }
            }}
            onCloudRemove={async (id) => {
              try {
                await remove("future_buyers", id);
                setFutureBuyers(futureBuyers.filter(i => i.id !== id));
              } catch (e) { alert("Delete failed: " + e.message); }
            }}
          />
        ) : view === "vendors" ? (
          <Vendors
            isCloud={isCloud}
            cloudItems={vendors}
            onCloudSave={async (item) => {
              try {
                const saved = await upsert("vendors", item);
                const exists = vendors.find(i => i.id === item.id);
                setVendors(exists ? vendors.map(i => i.id === item.id ? saved : i) : [...vendors, saved]);
              } catch (e) { alert("Save failed: " + e.message); }
            }}
            onCloudRemove={async (id) => {
              try {
                await remove("vendors", id);
                setVendors(vendors.filter(i => i.id !== id));
              } catch (e) { alert("Delete failed: " + e.message); }
            }}
          />
        ) : view === "social" ? (
          <SocialMediaTab transactions={transactions} isCloud={isCloud} />
        ) : (
          <>
            <div style={styles.searchBar}>
              <Search size={16} style={{ color: "var(--ink-soft)" }} />
              <input type="text" placeholder="Search by address, party, or city…"
                value={search} onChange={(e) => setSearch(e.target.value)} style={styles.searchInput} />
            </div>
            {/* Cleanup button only on Closed tab — bulk-deletes photos from
                closed listings to free Supabase storage. Keeps NWMLS printouts
                and other documents. */}
            {view === "closed" && isCloud && filtered.some(t => (t.documents || []).some(d => d.section === "photo")) && (
              <ClosedPhotoCleanupButton
                transactions={filtered}
                onUpdate={async (txn) => { await handleSave(txn); }}
              />
            )}
            {filtered.length === 0 ? (
              <EmptyState type={view} onCreate={() => setEditing(newTransaction(view === "buyers" ? "buyer" : "listing"))} />
            ) : (
              <div style={styles.cardGrid}>
                {filtered.map(t => <TransactionCard key={t.id} txn={t} onClick={() => setDetail(t)} onUpdate={handleSave} />)}
              </div>
            )}
          </>
        )}
      </main>

      {editing && <FormModal txn={editing} onClose={() => setEditing(null)} onSave={handleSave} contactDirectory={getContactDirectory(transactions)} />}
      {detail && !editing && (
        <DetailModal txn={detail} onClose={() => setDetail(null)}
          onEdit={() => setEditing(detail)} onDelete={() => handleDelete(detail.id)} onUpdate={handleSave} isCloud={isCloud} />
      )}

      {/* Quick Add floating button — always visible */}
      <QuickAddFAB
        open={showQuickAdd}
        setOpen={setShowQuickAdd}
        onNewListing={() => { setShowQuickAdd(false); setEditing(newTransaction("listing")); }}
        onNewBuyer={() => { setShowQuickAdd(false); setEditing(newTransaction("buyer")); }}
        onFutureListing={() => { setShowQuickAdd(false); setView("futureListings"); }}
        onFutureBuyer={() => { setShowQuickAdd(false); setView("futureBuyers"); }}
        onVendor={() => { setShowQuickAdd(false); setView("vendors"); }}
        onSearch={() => { setShowQuickAdd(false); setShowGlobalSearch(true); }}
      />

      {/* Global Search modal — Cmd+K or click the FAB option */}
      {showGlobalSearch && (
        <GlobalSearch
          transactions={transactions}
          onClose={() => setShowGlobalSearch(false)}
          onOpenTxn={(txn) => { setShowGlobalSearch(false); setDetail(txn); }}
          onGoToView={(viewId) => { setShowGlobalSearch(false); setView(viewId); }}
        />
      )}

      {/* Template editor — for managing prelist & closing checklists */}
      {showTemplateEditor && (
        <TemplateEditorModal
          kind={showTemplateEditor}
          onClose={() => setShowTemplateEditor(null)}
          isCloud={isCloud}
          updateSetting={updateSetting}
        />
      )}

      {/* Migration modal — one-click upload local data to cloud */}
      {showMigration && (
        <MigrationModal
          onClose={() => setShowMigration(false)}
          onComplete={async () => {
            // Reload everything from cloud after migration
            try {
              const [txns, fl, fb, vds] = await Promise.all([
                loadAll("transactions"), loadAll("future_listings"),
                loadAll("future_buyers"), loadAll("vendors"),
              ]);
              setTransactions(txns.map(ensureTxnSchema));
              setFutureListings(fl); setFutureBuyers(fb); setVendors(vds);
            } catch (e) { console.error(e); }
          }}
        />
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// HOME BASE — daily landing page: links, pipeline at-a-glance, notes, todos
// ════════════════════════════════════════════════════════════════════════════
const DEFAULT_LINKS = [
  { id: "nwmls",   label: "NWMLS",             url: "https://www.nwmls.com",                    icon: "🏠", color: "#1d4e89", iconMode: "favicon" },
  { id: "pl",      label: "Paperless Pipeline",url: "https://app.paperlesspipeline.com",        icon: "📋", color: "#2d8c5c", iconMode: "favicon" },
  { id: "cowlitz", label: "Cowlitz Assessor",  url: "https://www.cowlitzwa.gov/178/Assessor",   icon: "🗺️", color: "#7b4e2b", iconMode: "favicon" },
  { id: "gmail",   label: "Gmail",             url: "https://mail.google.com",                  icon: "✉️", color: "#c5221f", iconMode: "favicon" },
  { id: "cal",     label: "Calendar",          url: "https://calendar.google.com",              icon: "📅", color: "#1a73e8", iconMode: "favicon" },
  { id: "zillow",  label: "Zillow",            url: "https://www.zillow.com",                   icon: "🏡", color: "#006aff", iconMode: "favicon" },
  { id: "redfin",  label: "Redfin",            url: "https://www.redfin.com",                   icon: "🔍", color: "#a02021", iconMode: "favicon" },
  { id: "docusign",label: "DocuSign",          url: "https://www.docusign.com",                 icon: "✍️", color: "#ffcc22", iconMode: "favicon" },
  { id: "chatgpt", label: "ChatGPT",           url: "https://chat.openai.com",                  icon: "🤖", color: "#10a37f", iconMode: "favicon" },
];

// Returns the Google favicon service URL for a given site URL.
// Returns null if we can't parse a hostname.
function faviconUrl(url) {
  try {
    const u = new URL(url);
    return `https://www.google.com/s2/favicons?domain=${u.hostname}&sz=64`;
  } catch (e) { return null; }
}

const LINKS_STORAGE_KEY = "jct_home_links";
// Shadow copy of the WHOLE cloud settings blob, written locally on every
// updateSetting call. Used on load to rescue entries the cloud may have
// lost (slow save never persisted, Supabase hiccup, bad realtime echo,
// another tab that wrote a stale blob). Only arrays and objects are
// rescued — never overwrites a non-empty cloud value with a stale one.
const SETTINGS_SHADOW_KEY = "jct_settings_shadow_v1";

// Merge cloud settings with the local shadow. For every key:
//  - If both sides are arrays: union by a stable key (id || url || label ||
//    JSON) so a slow cloud save that missed one entry doesn't permanently
//    lose it. Cloud ordering wins; shadow-only items are appended.
//  - If both sides are objects: prefer cloud, fill gaps from shadow.
//  - Otherwise: cloud wins unless cloud is nullish/empty, in which case
//    shadow wins.
function rescueMergeSettings(cloud, shadow) {
  if (!shadow || typeof shadow !== "object") return cloud || {};
  if (!cloud || typeof cloud !== "object") return shadow;
  const out = { ...cloud };
  for (const key of Object.keys(shadow)) {
    const c = cloud[key];
    const s = shadow[key];
    if (Array.isArray(c) && Array.isArray(s)) {
      const keyOf = (item) => {
        if (!item || typeof item !== "object") return JSON.stringify(item);
        return item.id || item.url || item.label || item.name || JSON.stringify(item);
      };
      const seen = new Set(c.map(keyOf));
      const missing = s.filter(item => !seen.has(keyOf(item)));
      out[key] = missing.length > 0 ? [...c, ...missing] : c;
    } else if (c && typeof c === "object" && s && typeof s === "object") {
      out[key] = { ...s, ...c };
    } else if (c === undefined || c === null || c === "") {
      out[key] = s;
    } else {
      out[key] = c;
    }
  }
  return out;
}
const NOTES_STORAGE_KEY = "jct_quick_notes";
const TODOS_TODAY_KEY = "jct_todos_today";
const TODOS_GENERAL_KEY = "jct_todos_general";
const LAYOUT_STORAGE_KEY = "jct_home_layout_v1";
const CUSTOM_LISTS_KEY = "jct_custom_lists";
const HABITS_KEY = "jct_habits";
const CALENDAR_EVENTS_KEY = "jct_calendar_events";

// Widget definitions — every available widget on the home page
const WIDGET_TYPES = {
  todoReminders: { label: "To-Do Reminders",      size: "small", description: "Items from your To-Dos tab with active reminders" },
  notes:         { label: "Quick Notes",          size: "small", description: "Scratchpad — auto-saves" },
  next7:         { label: "Next 7 Days",          size: "small", description: "Upcoming milestone deadlines" },
  checkIns:      { label: "Lead Check-Ins",       size: "small", description: "Future Listings & Buyers due for follow-up" },
  calendar:      { label: "Calendar",             size: "large", description: "Month view with milestones + your own events" },
  quickLaunch:   { label: "Quick Launch",         size: "large", description: "Website tiles (Gmail, NWMLS, etc.)" },
  recent:        { label: "Recent Transactions",  size: "small", description: "Last 4 deals you touched" },
  calculator:    { label: "Mortgage Calculator",  size: "small", description: "Payment + commission split" },
  contactLookup: { label: "Quick Contact Lookup", size: "small", description: "Search any contact from any transaction" },
  habits:        { label: "Habit Tracker",        size: "small", description: "Track daily habits + streaks" },
};

// Default layout — what shows up on first load
const DEFAULT_LAYOUT = [
  { id: "w_todo_reminders", type: "todoReminders", col: "left" },
  { id: "w_check_ins", type: "checkIns", col: "right" },
  { id: "w_quick_launch", type: "quickLaunch", col: "full" },
  { id: "w_next7", type: "next7", col: "left" },
  { id: "w_calendar", type: "calendar", col: "right" },
  { id: "w_notes", type: "notes", col: "left" },
  { id: "w_recent", type: "recent", col: "right" },
];

// Kalama, WA coords for the weather widget (Open-Meteo — no API key needed)
const HOME_LAT = 46.0093;
const HOME_LON = -122.8443;
const HOME_LABEL = "Kalama, WA";

// ─── Home Search Bar ────────────────────────────────────────────────────────
// Inline live-search at the top of the Home tab. Searches across transactions,
// future listings/buyers, vendors, contacts, Quick Launch links, and app tabs.
// Results are click-to-jump: a transaction opens its modal, a future listing
// opens its tab, a Quick Launch link opens the URL in a new tab, a tab name
// navigates there.
function HomeSearchBar({ transactions, futureListings, futureBuyers, vendors, appSettings, onOpen, onGoToView }) {
  const [query, setQuery] = useState("");
  const [showResults, setShowResults] = useState(false);
  const containerRef = useRef(null);

  // Close the dropdown when clicking outside
  useEffect(() => {
    const onDocClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setShowResults(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return [];
    const out = [];
    const match = (text) => text && String(text).toLowerCase().includes(q);

    // Transactions
    for (const t of (transactions || [])) {
      const contactMatch = (t.sellerContactsList || []).concat(t.buyerContactsList || [])
        .some(c => match(c?.name) || match(c?.email) || match(c?.phone));
      if (match(t.address) || match(t.city) || match(t.sellerName) || match(t.buyerName)
          || match(t.status) || contactMatch) {
        out.push({
          kind: "transaction",
          id: t.id,
          label: t.address || "(no address)",
          sub: [t.city, t.status].filter(Boolean).join(" · "),
          onOpen: () => onOpen && onOpen(t),
        });
      }
    }

    // Future listings
    for (const f of (futureListings || [])) {
      if (match(f.address) || match(f.city) || match(f.ownerName)
          || match(f.ownerPhone) || match(f.ownerEmail) || match(f.notes)) {
        out.push({
          kind: "future listing",
          id: f.id,
          label: f.address || f.ownerName || "(unnamed)",
          sub: ["Future Listing", f.ownerName].filter(Boolean).join(" · "),
          onOpen: () => onGoToView && onGoToView("futureListings"),
        });
      }
    }

    // Future buyers
    for (const b of (futureBuyers || [])) {
      if (match(b.name) || match(b.phone) || match(b.email) || match(b.criteria) || match(b.notes)) {
        out.push({
          kind: "future buyer",
          id: b.id,
          label: b.name || "(unnamed)",
          sub: ["Future Buyer", b.criteria].filter(Boolean).join(" · "),
          onOpen: () => onGoToView && onGoToView("futureBuyers"),
        });
      }
    }

    // Vendors
    for (const v of (vendors || [])) {
      if (match(v.name) || match(v.service) || match(v.phone) || match(v.email) || match(v.notes)) {
        out.push({
          kind: "vendor",
          id: v.id,
          label: v.name || "(unnamed)",
          sub: ["Vendor", v.service].filter(Boolean).join(" · "),
          onOpen: () => onGoToView && onGoToView("vendors"),
        });
      }
    }

    // Quick Launch links
    const links = (appSettings?.home_links) || [];
    for (const l of links) {
      if (match(l.label) || match(l.url)) {
        out.push({
          kind: "link",
          id: l.url || l.label,
          label: l.label || l.url,
          sub: l.url,
          onOpen: () => { if (l.url) window.open(l.url, "_blank", "noopener"); },
        });
      }
    }

    // App tabs — type "pipeline" and get there in one click
    const tabs = [
      { id: "home", label: "Home" },
      { id: "todos", label: "To-Dos" },
      { id: "dashboard", label: "Pipeline" },
      { id: "futureListings", label: "Future Listings" },
      { id: "listings", label: "Active Transactions" },
      { id: "buyers", label: "Pending Transactions" },
      { id: "closed", label: "Closed Transactions" },
      { id: "futureBuyers", label: "Future Buyers" },
      { id: "vendors", label: "Vendors" },
      { id: "social", label: "Social Media" },
    ];
    for (const tab of tabs) {
      if (match(tab.label)) {
        out.push({
          kind: "tab",
          id: `tab_${tab.id}`,
          label: `Open ${tab.label}`,
          sub: "Jump to tab",
          onOpen: () => onGoToView && onGoToView(tab.id),
        });
      }
    }

    return out.slice(0, 30); // cap to keep the dropdown scannable
  }, [q, transactions, futureListings, futureBuyers, vendors, appSettings, onOpen, onGoToView]);

  const badgeColor = {
    "transaction":    "#1A2C47",
    "future listing": "#5E8B7E",
    "future buyer":   "#9B7E4E",
    "vendor":         "#7A4A6E",
    "link":           "#1F6FD1",
    "tab":            "#8A7E6B",
  };

  return (
    <div ref={containerRef} style={{ position: "relative", margin: "0 0 16px 0" }}>
      <div style={{ position: "relative" }}>
        <Search size={16} style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: "var(--ink-soft)", pointerEvents: "none" }} />
        <input
          type="search"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setShowResults(true); }}
          onFocus={() => setShowResults(true)}
          placeholder="Search transactions, future leads, vendors, contacts, links, tabs…"
          style={{
            width: "100%",
            padding: "12px 14px 12px 40px",
            border: "1px solid var(--ink-line)",
            borderRadius: 10,
            background: "var(--paper)",
            color: "var(--ink)",
            fontSize: 14,
            fontFamily: "inherit",
            outline: "none",
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { setQuery(""); setShowResults(false); e.currentTarget.blur(); }
            else if (e.key === "Enter" && results[0]) { results[0].onOpen(); setShowResults(false); }
          }}
        />
        {query && (
          <button
            onClick={() => { setQuery(""); setShowResults(false); }}
            style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: "var(--ink-soft)", padding: 4 }}
            title="Clear">
            <X size={16} />
          </button>
        )}
      </div>
      {showResults && q && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, marginTop: 4,
          background: "var(--paper)", border: "1px solid var(--ink-line)",
          borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
          maxHeight: 420, overflowY: "auto", zIndex: 30,
        }}>
          {results.length === 0 ? (
            <div style={{ padding: "14px 16px", color: "var(--ink-soft)", fontSize: 13, fontStyle: "italic" }}>
              No matches for "{query}".
            </div>
          ) : (
            results.map((r, i) => (
              <button
                key={`${r.kind}_${r.id}_${i}`}
                onClick={() => { r.onOpen(); setShowResults(false); setQuery(""); }}
                style={{
                  width: "100%", padding: "10px 14px",
                  background: "transparent", border: "none",
                  borderBottom: i === results.length - 1 ? "none" : "1px solid var(--ink-line)",
                  cursor: "pointer", textAlign: "left", fontFamily: "inherit",
                  display: "flex", gap: 10, alignItems: "center",
                }}
                onMouseEnter={(e) => e.currentTarget.style.background = "var(--paper-soft, #F5F1E8)"}
                onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}>
                <span style={{
                  fontSize: 9, textTransform: "uppercase", letterSpacing: "0.08em",
                  fontWeight: 700, color: "#fff",
                  background: badgeColor[r.kind] || "var(--ink)",
                  padding: "2px 6px", borderRadius: 4, flexShrink: 0,
                }}>{r.kind}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {r.label}
                  </div>
                  {r.sub && (
                    <div style={{ fontSize: 11, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {r.sub}
                    </div>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// HOME BASE — fully customizable widget dashboard
// Edit mode lets you add/remove/reorder widgets across two columns.
// All widget data and layout auto-saves per device.
// ════════════════════════════════════════════════════════════════════════════
function HomeBase({ transactions, stats, futureListings, futureBuyers, vendors, todoLists, onTodoListsCloudSave, appSettings, updateSetting, isCloud, onOpen, onNewListing, onNewBuyer, onGoToPipeline, onGoToView }) {
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  const [editMode, setEditMode] = useState(false);
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [weather, setWeather] = useState(null);
  const [draggedId, setDraggedId] = useState(null);
  // Skip the next cloud-triggered reload when WE were the ones who just
  // wrote the layout. Prevents the save/reload feedback loop that was
  // making widget add/remove silently revert.
  const skipNextCloudLoadRef = useRef(false);

  // Load layout. Cloud → from appSettings; local → from localStorage.
  // Either way migrate deprecated to-do widgets and ensure todoReminders exists.
  useEffect(() => {
    const migrate = (parsed) => {
      const deprecatedTypes = new Set(["todosToday", "todosGeneral", "customList"]);
      const cleaned = parsed.filter(w => !deprecatedTypes.has(w.type));
      const hasTodoReminders = cleaned.some(w => w.type === "todoReminders");
      if (!hasTodoReminders) {
        cleaned.unshift({ id: "w_todo_reminders", type: "todoReminders", col: "left" });
      }
      return cleaned;
    };

    if (isCloud) {
      // If we just wrote this layout ourselves, skip the echo — the cloud
      // has what we have, no need to reload.
      if (skipNextCloudLoadRef.current) {
        skipNextCloudLoadRef.current = false;
        return;
      }
      const cloudLayout = appSettings?.home_layout;
      if (cloudLayout && Array.isArray(cloudLayout) && cloudLayout.length > 0) {
        setLayout(migrate(cloudLayout));
      }
      return;
    }

    try {
      const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (saved) setLayout(migrate(JSON.parse(saved)));
    } catch (e) {}
  }, [isCloud, appSettings?.home_layout]);

  // Save layout: cloud → user_settings, local → localStorage
  useEffect(() => {
    if (isCloud) {
      // Skip the very first auto-save (when layout is still DEFAULT_LAYOUT)
      // so we don't overwrite a synced layout that's still being loaded.
      if (layout !== DEFAULT_LAYOUT && updateSetting) {
        // Mark that the next appSettings update is our own echo — the load
        // effect should ignore it and keep our local layout.
        skipNextCloudLoadRef.current = true;
        updateSetting("home_layout", layout);
      }
    } else {
      try { localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout)); } catch (e) {}
    }
  }, [layout, isCloud]);

  // Weather
  useEffect(() => {
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${HOME_LAT}&longitude=${HOME_LON}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=America%2FLos_Angeles&forecast_days=1`)
      .then(r => r.json()).then(setWeather).catch(() => setWeather({ error: true }));
  }, []);

  const urgent = stats.upcoming.filter(u => {
    const lead = u.milestone.reminderDays ?? DEFAULT_REMINDER_DAYS;
    return u.days <= Math.max(lead, 0);
  });

  // Widget operations
  const addWidget = (type) => {
    const newWidget = {
      id: `w_${newId()}`,
      type,
      col: WIDGET_TYPES[type].size === "large" ? "full" : "left",
    };
    setLayout([...layout, newWidget]);
    setShowAddPanel(false);
  };
  const removeWidget = (id) => setLayout(layout.filter(w => w.id !== id));
  const moveWidget = (id, newCol) => setLayout(layout.map(w => w.id === id ? { ...w, col: newCol } : w));
  const resetLayout = () => {
    if (!confirm("Reset to default layout? Your widget data won't be lost — just the arrangement.")) return;
    setLayout(DEFAULT_LAYOUT);
  };

  // Drag-and-drop reorder
  const onDragStart = (id) => setDraggedId(id);
  const onDragEnd = () => setDraggedId(null);
  const onDropOn = (targetId, targetCol) => {
    if (!draggedId || draggedId === targetId) return;
    const dragged = layout.find(w => w.id === draggedId);
    if (!dragged) return;
    const without = layout.filter(w => w.id !== draggedId);
    const targetIdx = without.findIndex(w => w.id === targetId);
    const updated = { ...dragged, col: targetCol };
    const next = [...without.slice(0, targetIdx + 1), updated, ...without.slice(targetIdx + 1)];
    setLayout(next);
    setDraggedId(null);
  };
  const onDropOnEmptyCol = (col) => {
    if (!draggedId) return;
    const dragged = layout.find(w => w.id === draggedId);
    if (!dragged) return;
    const without = layout.filter(w => w.id !== draggedId);
    setLayout([...without, { ...dragged, col }]);
    setDraggedId(null);
  };

  // Sort widgets into the three column buckets while preserving order
  const fullWidgets = layout.filter(w => w.col === "full");
  const leftWidgets = layout.filter(w => w.col === "left");
  const rightWidgets = layout.filter(w => w.col === "right");

  // Which widget types are available to add (filters out single-instance ones already present)
  const availableToAdd = Object.entries(WIDGET_TYPES).filter(([type, def]) => {
    if (def.multiple) return true;
    return !layout.some(w => w.type === type);
  });

  const widgetProps = {
    transactions, stats, onOpen, urgent, weather, editMode,
    futureListings: futureListings || [],
    futureBuyers: futureBuyers || [],
    vendors: vendors || [],
    todoLists: todoLists || [],
    onTodoListsCloudSave,
    appSettings: appSettings || {},
    updateSetting,
    isCloud,
    onGoToView,
  };

  return (
    <>
      {/* Greeting + weather + edit controls */}
      <div style={styles.greetingRow}>
        <div>
          <div style={styles.greeting}>{greetingFor(new Date())}, Jesse.</div>
          <div style={styles.greetingSub}>
            {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {!editMode && <WeatherWidget data={weather} />}
          <div style={{ display: "flex", gap: 6, flexDirection: "column" }}>
            <button
              onClick={() => setEditMode(!editMode)}
              style={{ ...styles.btn, ...(editMode ? styles.btnPrimary : styles.btnGhost), padding: "8px 12px", fontSize: 12 }}
            >
              {editMode ? <><CheckCircle2 size={12} /> Done</> : <><Edit3 size={12} /> Customize</>}
            </button>
            {editMode && (
              <button
                onClick={resetLayout}
                style={{ ...styles.btn, ...styles.btnGhost, padding: "6px 10px", fontSize: 11 }}
              >
                Reset layout
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Global search — type anything, jump anywhere */}
      {!editMode && (
        <HomeSearchBar
          transactions={transactions}
          futureListings={futureListings}
          futureBuyers={futureBuyers}
          vendors={vendors}
          appSettings={appSettings}
          onOpen={onOpen}
          onGoToView={onGoToView}
        />
      )}

      {urgent.length > 0 && !editMode && (
        <button onClick={onGoToPipeline} style={styles.urgentPill}>
          <AlertTriangle size={14} /> {urgent.length} milestone{urgent.length === 1 ? "" : "s"} need{urgent.length === 1 ? "s" : ""} attention — open Pipeline
          <ChevronRight size={14} />
        </button>
      )}

      {editMode && (
        <div style={styles.editModeBanner}>
          <Edit3 size={14} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Customize mode</div>
            <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>
              Drag any widget to a new position. Click × to remove. Click "Add widget" to add more.
            </div>
          </div>
          <button onClick={() => setShowAddPanel(true)} style={{ ...styles.btn, ...styles.btnPrimary, padding: "8px 14px", fontSize: 13 }}>
            <Plus size={13} /> Add widget
          </button>
        </div>
      )}

      {/* FULL-WIDTH widgets */}
      {fullWidgets.map(w => (
        <WidgetSlot key={w.id} widget={w} editMode={editMode}
          onRemove={removeWidget} onDragStart={onDragStart} onDragEnd={onDragEnd}
          onDropOn={onDropOn} draggedId={draggedId}
          onMove={moveWidget}>
          {renderWidget(w, widgetProps)}
        </WidgetSlot>
      ))}

      {/* TWO COLUMNS */}
      <div style={styles.widgetGrid} className="widget-grid">
        <ColumnDropZone col="left" editMode={editMode} draggedId={draggedId}
          onDropOnEmptyCol={onDropOnEmptyCol} empty={leftWidgets.length === 0}>
          {leftWidgets.map(w => (
            <WidgetSlot key={w.id} widget={w} editMode={editMode}
              onRemove={removeWidget} onDragStart={onDragStart} onDragEnd={onDragEnd}
              onDropOn={onDropOn} draggedId={draggedId}
              onMove={moveWidget}>
              {renderWidget(w, widgetProps)}
            </WidgetSlot>
          ))}
        </ColumnDropZone>
        <ColumnDropZone col="right" editMode={editMode} draggedId={draggedId}
          onDropOnEmptyCol={onDropOnEmptyCol} empty={rightWidgets.length === 0}>
          {rightWidgets.map(w => (
            <WidgetSlot key={w.id} widget={w} editMode={editMode}
              onRemove={removeWidget} onDragStart={onDragStart} onDragEnd={onDragEnd}
              onDropOn={onDropOn} draggedId={draggedId}
              onMove={moveWidget}>
              {renderWidget(w, widgetProps)}
            </WidgetSlot>
          ))}
        </ColumnDropZone>
      </div>

      {showAddPanel && (
        <AddWidgetPanel
          available={availableToAdd}
          onAdd={addWidget}
          onClose={() => setShowAddPanel(false)}
        />
      )}
    </>
  );
}

// ─── Widget Slot (wrapper with drag handles + remove button) ─────────────────
function WidgetSlot({ widget, editMode, children, onRemove, onDragStart, onDragEnd, onDropOn, draggedId, onMove }) {
  const isDragging = draggedId === widget.id;
  const def = WIDGET_TYPES[widget.type] || { label: widget.type };
  return (
    <div
      draggable={editMode}
      onDragStart={() => onDragStart(widget.id)}
      onDragEnd={onDragEnd}
      onDragOver={(e) => { if (editMode && draggedId) e.preventDefault(); }}
      onDrop={() => onDropOn(widget.id, widget.col)}
      style={{
        ...styles.widgetSlot,
        ...(editMode ? styles.widgetSlotEdit : {}),
        ...(isDragging ? styles.widgetSlotDragging : {}),
        marginBottom: 16,
      }}
    >
      {editMode && (
        <div style={styles.widgetEditBar}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, cursor: "grab", color: "var(--ink-soft)" }}>
            <Grip /> <span style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.08em" }}>{def.label}</span>
          </div>
          <div style={{ display: "flex", gap: 4 }}>
            {widget.col !== "full" && (
              <button onClick={() => onMove(widget.id, "full")} style={styles.widgetEditBtn} title="Make full-width">
                ↔
              </button>
            )}
            {widget.col === "full" && (
              <button onClick={() => onMove(widget.id, "left")} style={styles.widgetEditBtn} title="Make column-width">
                ↕
              </button>
            )}
            {widget.col === "right" && (
              <button onClick={() => onMove(widget.id, "left")} style={styles.widgetEditBtn} title="Move to left column">
                ←
              </button>
            )}
            {widget.col === "left" && (
              <button onClick={() => onMove(widget.id, "right")} style={styles.widgetEditBtn} title="Move to right column">
                →
              </button>
            )}
            <button onClick={() => onRemove(widget.id)} style={{ ...styles.widgetEditBtn, color: "#a94d4d" }} title="Remove">
              <X size={12} />
            </button>
          </div>
        </div>
      )}
      <div style={editMode ? { pointerEvents: "none", opacity: 0.85 } : {}}>
        {children}
      </div>
    </div>
  );
}

function Grip() {
  return (
    <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
      <circle cx="2" cy="2" r="1.2" /><circle cx="8" cy="2" r="1.2" />
      <circle cx="2" cy="7" r="1.2" /><circle cx="8" cy="7" r="1.2" />
      <circle cx="2" cy="12" r="1.2" /><circle cx="8" cy="12" r="1.2" />
    </svg>
  );
}

function ColumnDropZone({ col, editMode, draggedId, onDropOnEmptyCol, empty, children }) {
  return (
    <div
      onDragOver={(e) => { if (editMode && draggedId) e.preventDefault(); }}
      onDrop={() => empty && onDropOnEmptyCol(col)}
      style={{
        ...(editMode && empty ? styles.columnEmptyDrop : {}),
      }}
    >
      {children}
      {editMode && empty && (
        <div style={{ textAlign: "center", color: "var(--ink-soft)", fontSize: 12, padding: 24 }}>
          Drop a widget here
        </div>
      )}
    </div>
  );
}

// ─── Widget Renderer (dispatch by type) ─────────────────────────────────────
function renderWidget(widget, props) {
  const { transactions, stats, onOpen, urgent, weather, futureListings, futureBuyers, isCloud, onGoToView } = props;
  switch (widget.type) {
    case "todoReminders":return <TodoRemindersWidget onGoToView={onGoToView} isCloud={props.isCloud} cloudItems={props.todoLists} onCloudSave={props.onTodoListsCloudSave} />;
    case "notes":        return <NotesWidget isCloud={props.isCloud} appSettings={props.appSettings} updateSetting={props.updateSetting} />;
    case "next7":        return <Next7Widget transactions={transactions} onOpen={onOpen} isCloud={props.isCloud} appSettings={props.appSettings} />;
    case "checkIns":     return <CheckInsWidget futureListings={futureListings} futureBuyers={futureBuyers} isCloud={isCloud} onGoToView={onGoToView} />;
    case "calendar":     return <CalendarWidget transactions={transactions} onOpen={onOpen} isCloud={props.isCloud} appSettings={props.appSettings} updateSetting={props.updateSetting} />;
    case "quickLaunch":  return <QuickLaunchWidget homeEditMode={props.editMode} isCloud={props.isCloud} appSettings={props.appSettings} updateSetting={props.updateSetting} />;
    case "recent":       return <RecentWidget transactions={transactions} onOpen={onOpen} />;
    case "calculator":   return <CalculatorWidget />;
    case "contactLookup":return <ContactLookupWidget
      transactions={transactions}
      onOpen={onOpen}
      futureListings={futureListings}
      futureBuyers={futureBuyers}
      vendors={props.vendors || []}
    />;
    case "habits":       return <HabitsWidget isCloud={props.isCloud} appSettings={props.appSettings} updateSetting={props.updateSetting} />;
    // Legacy widget types — kept so existing saved layouts don't crash on load.
    // They render nothing; user is expected to remove them in Customize mode.
    case "todosToday":   return null;
    case "todosGeneral": return null;
    case "customList":   return null;
    default: return <div style={{ padding: 20, color: "var(--ink-soft)" }}>Unknown widget: {widget.type}</div>;
  }
}

// ─── Add Widget Panel ─────────────────────────────────────────────────────────
function AddWidgetPanel({ available, onAdd, onClose }) {
  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Customize Home</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>Add a widget</div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          {available.length === 0 ? (
            <div style={{ padding: 40, textAlign: "center", color: "var(--ink-soft)" }}>
              All available widgets are already on your home page. Custom Lists can be added multiple times.
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
              {available.map(([type, def]) => (
                <button key={type} onClick={() => onAdd(type)} style={styles.addWidgetCard} data-add-widget="true">
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 15, fontWeight: 500, color: "var(--ink)" }}>
                    {def.label}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 4 }}>
                    {def.description}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// INDIVIDUAL WIDGETS
// ════════════════════════════════════════════════════════════════════════════

// ─── Todo List Widget (Today's / General — uses storage key prop) ───────────
function TodoListWidget({ storageKey, title, placeholder }) {
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try { const v = localStorage.getItem(storageKey); if (v) setItems(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [storageKey]);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(storageKey, JSON.stringify(items)); } catch (e) {}
  }, [items, storageKey, loaded]);
  return <TodoList title={title} items={items} onChange={setItems} placeholder={placeholder} />;
}

// ─── Custom List Widget — user-named, like a todo list ──────────────────────
function CustomListWidget({ widgetId }) {
  const key = `jct_custom_list_${widgetId}`;
  const titleKey = `jct_custom_list_title_${widgetId}`;
  const [items, setItems] = useState([]);
  const [title, setTitle] = useState("New List");
  const [editingTitle, setEditingTitle] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try { const v = localStorage.getItem(key); if (v) setItems(JSON.parse(v)); } catch (e) {}
    try { const t = localStorage.getItem(titleKey); if (t) setTitle(t); } catch (e) {}
    setLoaded(true);
  }, [key, titleKey]);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(key, JSON.stringify(items)); } catch (e) {}
  }, [items, key, loaded]);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(titleKey, title); } catch (e) {}
  }, [title, titleKey, loaded]);

  return (
    <TodoList
      title={editingTitle ? (
        <input type="text" value={title} autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => setEditingTitle(false)}
          onKeyDown={(e) => { if (e.key === "Enter") setEditingTitle(false); }}
          style={{ ...styles.input, padding: "2px 6px", fontSize: 17, fontFamily: "var(--font-display)", fontWeight: 500, width: "100%" }} />
      ) : (
        <span onClick={() => setEditingTitle(true)} style={{ cursor: "text" }} title="Click to rename">
          {title} <Edit3 size={11} style={{ color: "var(--ink-soft)", opacity: 0.5, verticalAlign: 0 }} />
        </span>
      )}
      items={items}
      onChange={setItems}
      placeholder="Add an item…"
    />
  );
}

// ─── Notes Widget ────────────────────────────────────────────────────────────
function NotesWidget({ isCloud, appSettings, updateSetting }) {
  // We use localValue as the immediately-displayed text so typing is responsive,
  // and debounce writes to the cloud. In local mode, localValue IS the source.
  const [localValue, setLocalValue] = useState("");
  const [loaded, setLoaded] = useState(false);
  const debounceRef = useRef(null);

  // Initial load
  useEffect(() => {
    if (isCloud) {
      setLocalValue(appSettings?.quick_notes || "");
      setLoaded(true);
      return;
    }
    try { const v = localStorage.getItem(NOTES_STORAGE_KEY); if (v) setLocalValue(v); } catch (e) {}
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCloud]);

  // Track external changes from cloud realtime (only in cloud mode)
  useEffect(() => {
    if (!isCloud) return;
    const cloudVal = appSettings?.quick_notes || "";
    // Only adopt the cloud value if we're not in the middle of editing
    if (debounceRef.current === null && cloudVal !== localValue) {
      setLocalValue(cloudVal);
    }
  }, [isCloud, appSettings?.quick_notes]);

  // Save: cloud (debounced) or localStorage (immediate)
  const handleChange = (e) => {
    const v = e.target.value;
    setLocalValue(v);
    if (!loaded) return;
    if (isCloud) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        updateSetting && updateSetting("quick_notes", v);
        debounceRef.current = null;
      }, 800);
    } else {
      try { localStorage.setItem(NOTES_STORAGE_KEY, v); } catch (e2) {}
    }
  };

  return (
    <div>
      <h2 style={styles.sectionTitle}>Quick Notes</h2>
      <textarea value={localValue} onChange={handleChange}
        placeholder="Scratchpad — call notes, lead reminders, anything. Auto-saves."
        style={styles.notesPad} />
    </div>
  );
}

// ─── Next 7 Days Widget ──────────────────────────────────────────────────────
function Next7Widget({ transactions, onOpen, isCloud, appSettings }) {
  // Calendar events: cloud → appSettings.calendar_events; local → poll localStorage
  const [localCalendarEvents, setLocalCalendarEvents] = useState([]);
  const calendarEvents = isCloud ? (appSettings?.calendar_events || []) : localCalendarEvents;

  useEffect(() => {
    if (isCloud) return;
    const reload = () => {
      try {
        const stored = localStorage.getItem(CALENDAR_EVENTS_KEY);
        setLocalCalendarEvents(stored ? JSON.parse(stored) : []);
      } catch (e) { setLocalCalendarEvents([]); }
    };
    reload();
    const id = setInterval(reload, 3000);
    return () => clearInterval(id);
  }, [isCloud]);

  const next7 = useMemo(() => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(today); d.setDate(today.getDate() + i);
      const iso = formatLocalDate(d);
      const events = [];
      // Transaction milestones
      transactions
        .filter(t => t.status !== "closed" && t.status !== "fellThrough")
        .forEach(t => t.milestones.forEach(m => {
          if (m.date === iso && !m.complete) events.push({ kind: "milestone", txn: t, milestone: m });
        }));
      // Personal calendar events
      calendarEvents
        .filter(ev => ev.date === iso)
        .forEach(ev => events.push({ kind: "personal", event: ev }));
      days.push({ date: d, iso, events });
    }
    return days;
  }, [transactions, calendarEvents]);

  return (
    <div>
      <h2 style={styles.sectionTitle}>Next 7 Days</h2>
      <div style={styles.next7Box}>
        {next7.map((d) => {
          const isToday = d.iso === formatLocalDate(new Date());
          return (
            <div key={d.iso} style={{ ...styles.next7Row, ...(isToday ? styles.next7Today : {}) }}>
              <div style={styles.next7Date}>
                <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em", opacity: 0.7 }}>
                  {d.date.toLocaleDateString("en-US", { weekday: "short" })}
                </div>
                <div style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 500 }}>
                  {d.date.getDate()}
                </div>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                {d.events.length === 0 ? (
                  <div style={{ color: "var(--ink-soft)", fontSize: 12, fontStyle: "italic" }}>—</div>
                ) : d.events.map((ev, i) => {
                  if (ev.kind === "milestone") {
                    return (
                      <button key={i} onClick={() => onOpen(ev.txn)} style={styles.next7Event}>
                        <span style={{ fontWeight: 500 }}>{ev.milestone.label}</span>
                        <span style={{ color: "var(--ink-soft)" }}> · {ev.txn.address?.split(",")[0]}</span>
                      </button>
                    );
                  }
                  // Personal calendar event — non-clickable but styled with accent dot
                  return (
                    <div key={i} style={{ ...styles.next7Event, cursor: "default", display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--accent)", flexShrink: 0 }} />
                      <span style={{ fontWeight: 500 }}>{ev.event.title}</span>
                      {ev.event.time && <span style={{ color: "var(--ink-soft)" }}> · {ev.event.time}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Calendar Widget ─────────────────────────────────────────────────────────
function CalendarWidget({ transactions, onOpen, isCloud, appSettings, updateSetting }) {
  const [viewDate, setViewDate] = useState(new Date());
  const [selectedISO, setSelectedISO] = useState(formatLocalDate(new Date()));
  const [localEvents, setLocalEvents] = useState([]);
  const [newEventText, setNewEventText] = useState("");
  const [loaded, setLoaded] = useState(false);

  // Cloud uses settings; local uses localStorage
  const events = isCloud ? (appSettings?.calendar_events || []) : localEvents;

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(CALENDAR_EVENTS_KEY); if (v) setLocalEvents(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);

  // Universal save — cloud or local
  const saveEvents = async (next) => {
    if (isCloud) {
      updateSetting && updateSetting("calendar_events", next);
    } else {
      setLocalEvents(next);
      try { localStorage.setItem(CALENDAR_EVENTS_KEY, JSON.stringify(next)); } catch (e) {}
    }
  };

  // Build month grid
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startWeekday = firstDay.getDay();
  const daysInMonth = lastDay.getDate();
  const monthName = viewDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // Collect milestones + events into a date-keyed map
  const dateMap = useMemo(() => {
    const m = {};
    transactions
      .filter(t => t.status !== "closed" && t.status !== "fellThrough")
      .forEach(t => t.milestones.forEach(ms => {
        if (!ms.date) return;
        if (!m[ms.date]) m[ms.date] = [];
        m[ms.date].push({ kind: "milestone", txn: t, milestone: ms });
      }));
    events.forEach(ev => {
      if (!m[ev.date]) m[ev.date] = [];
      m[ev.date].push({ kind: "event", event: ev });
    });
    return m;
  }, [transactions, events]);

  const todayISO = formatLocalDate(new Date());

  const goPrev = () => setViewDate(new Date(year, month - 1, 1));
  const goNext = () => setViewDate(new Date(year, month + 1, 1));
  const goToday = () => { setViewDate(new Date()); setSelectedISO(todayISO); };

  const cells = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = formatLocalDate(new Date(year, month, d));
    cells.push({ day: d, iso });
  }

  const selectedItems = dateMap[selectedISO] || [];

  const addEvent = () => {
    if (!newEventText.trim()) return;
    saveEvents([...events, { id: newId(), date: selectedISO, text: newEventText.trim(), created: Date.now() }]);
    setNewEventText("");
  };
  const removeEvent = (id) => saveEvents(events.filter(e => e.id !== id));

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <h2 style={{ ...styles.sectionTitle, margin: 0 }}>Calendar</h2>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <button onClick={goPrev} style={styles.iconBtn} title="Previous month">‹</button>
          <button onClick={goToday} style={{ ...styles.btn, ...styles.btnGhost, padding: "5px 10px", fontSize: 11 }}>Today</button>
          <button onClick={goNext} style={styles.iconBtn} title="Next month">›</button>
        </div>
      </div>
      <div style={styles.calBox}>
        <div style={styles.calMonth}>{monthName}</div>
        <div style={styles.calGrid}>
          {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
            <div key={i} style={styles.calDow}>{d}</div>
          ))}
          {cells.map((c, i) => {
            if (!c) return <div key={i} />;
            const dayItems = dateMap[c.iso] || [];
            const isToday = c.iso === todayISO;
            const isSelected = c.iso === selectedISO;
            return (
              <button key={i} onClick={() => setSelectedISO(c.iso)}
                style={{
                  ...styles.calCell,
                  ...(isToday ? styles.calCellToday : {}),
                  ...(isSelected ? styles.calCellSelected : {}),
                }}>
                <div style={{ fontWeight: isToday ? 700 : 500 }}>{c.day}</div>
                {dayItems.length > 0 && (
                  <div style={{ display: "flex", gap: 2, justifyContent: "center", marginTop: 2 }}>
                    {dayItems.slice(0, 3).map((it, j) => (
                      <div key={j} style={{
                        width: 4, height: 4, borderRadius: "50%",
                        background: it.kind === "milestone" ? "var(--accent)" : "var(--ink-soft)",
                      }} />
                    ))}
                  </div>
                )}
              </button>
            );
          })}
        </div>
        <div style={styles.calDetail}>
          <div style={{ fontSize: 11, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>
            {new Date(selectedISO + "T00:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
          </div>
          {selectedItems.length === 0 && (
            <div style={{ color: "var(--ink-soft)", fontSize: 12, fontStyle: "italic" }}>Nothing scheduled.</div>
          )}
          {selectedItems.map((it, i) => {
            if (it.kind === "milestone") {
              return (
                <button key={i} onClick={() => onOpen(it.txn)} style={styles.calItem}>
                  <div style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--accent)" }} />
                  <div style={{ flex: 1, fontSize: 13 }}>
                    <strong>{it.milestone.label}</strong>
                    <span style={{ color: "var(--ink-soft)" }}> · {it.txn.address?.split(",")[0]}</span>
                  </div>
                </button>
              );
            }
            return (
              <div key={i} style={styles.calItem}>
                <div style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--ink-soft)" }} />
                <div style={{ flex: 1, fontSize: 13 }}>{it.event.text}</div>
                <button onClick={() => removeEvent(it.event.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", cursor: "pointer", padding: 2 }}>
                  <X size={12} />
                </button>
              </div>
            );
          })}
          <div style={{ display: "flex", gap: 6, marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--ink-line)" }}>
            <input type="text" placeholder="Add personal event…"
              value={newEventText} onChange={(e) => setNewEventText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addEvent(); } }}
              style={{ ...styles.input, padding: "6px 10px", fontSize: 12 }} />
            <button onClick={addEvent} disabled={!newEventText.trim()}
              style={{ ...styles.btn, ...styles.btnPrimary, padding: "6px 10px", opacity: newEventText.trim() ? 1 : 0.5 }}>
              <Plus size={12} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Quick Launch Widget ─────────────────────────────────────────────────────
// `homeEditMode` is whether the WHOLE home page is in customize mode (drag widgets).
// `editingLinks` is whether THIS widget specifically is in tile-edit mode.
// We enable tile editing in both situations so the user doesn't have to learn
// the difference. (Note: the parent wraps widget content in pointer-events:none
// when homeEditMode is on, so this widget overrides that for its tile controls.)
function QuickLaunchWidget({ homeEditMode, isCloud, appSettings, updateSetting }) {
  const [localLinks, setLocalLinks] = useState(DEFAULT_LINKS);
  const [editingLinks, setEditingLinks] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Cloud → appSettings.home_links; local → localStorage
  const links = isCloud ? (appSettings?.home_links || DEFAULT_LINKS) : localLinks;

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(LINKS_STORAGE_KEY); if (v) setLocalLinks(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);

  // Universal save
  const saveLinks = (next) => {
    if (isCloud) {
      updateSetting && updateSetting("home_links", next);
    } else {
      setLocalLinks(next);
      try { localStorage.setItem(LINKS_STORAGE_KEY, JSON.stringify(next)); } catch (e) {}
    }
  };

  // Only enter per-tile edit mode when the user explicitly clicks "Edit" on
  // this widget. If we also entered edit mode during the HOME Customize mode,
  // the WidgetSlot wrapper's pointerEvents:none disables all the tile edit
  // controls (add/remove), which is confusing.
  const editing = editingLinks;

  return (
    <div>
      <div style={styles.sectionTitleRow}>
        <h2 style={styles.sectionTitle}>Quick Launch</h2>
        {!homeEditMode && (
          <button onClick={() => setEditingLinks(!editingLinks)}
            style={{ ...styles.btn, ...styles.btnGhost, padding: "4px 10px", fontSize: 12 }}>
            {editingLinks ? <><CheckCircle2 size={12} /> Done</> : <><Edit3 size={12} /> Edit</>}
          </button>
        )}
      </div>
      <QuickLaunch links={links} onChange={saveLinks} editing={editing} />
    </div>
  );
}

// ─── Recent Transactions Widget ──────────────────────────────────────────────
function RecentWidget({ transactions, onOpen }) {
  const recent = transactions.slice().reverse().slice(0, 4);
  return (
    <div>
      <h2 style={styles.sectionTitle}>Recent Transactions</h2>
      {recent.length === 0 ? (
        <div style={{ ...styles.next7Box, padding: 18, color: "var(--ink-soft)", fontSize: 13, fontStyle: "italic", textAlign: "center" }}>
          No transactions yet.
        </div>
      ) : (
        <div style={styles.recentList}>
          {recent.map(t => (
            <button key={t.id} onClick={() => onOpen(t)} style={styles.recentRow} data-urgent="true">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: "var(--font-display)", fontSize: 15, fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.address || "(no address)"}
                </div>
                <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                  {t.type === "listing" ? "Listing" : "Buyer"} · {lastName(t.sellerName) || "—"} → {lastName(t.buyerName) || "—"}
                </div>
              </div>
              <ChevronRight size={14} style={{ color: "var(--ink-soft)" }} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Mortgage / Commission Calculator Widget ─────────────────────────────────
function CalculatorWidget() {
  const [price, setPrice] = useState("500000");
  const [downPct, setDownPct] = useState("20");
  const [rate, setRate] = useState("7.0");
  const [years, setYears] = useState("30");
  const [commissionPct, setCommissionPct] = useState("3");

  const p = parseFloat(price) || 0;
  const dp = parseFloat(downPct) || 0;
  const r = parseFloat(rate) || 0;
  const n = parseFloat(years) || 30;
  const cp = parseFloat(commissionPct) || 0;

  const downAmount = p * (dp / 100);
  const loanAmount = p - downAmount;
  const monthlyRate = (r / 100) / 12;
  const totalMonths = n * 12;
  const monthlyPayment = monthlyRate > 0 && loanAmount > 0
    ? (loanAmount * monthlyRate * Math.pow(1 + monthlyRate, totalMonths)) / (Math.pow(1 + monthlyRate, totalMonths) - 1)
    : 0;
  const commission = p * (cp / 100);

  return (
    <div>
      <h2 style={styles.sectionTitle}>Calculator</h2>
      <div style={{ ...styles.todoBoxCard, padding: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
          <Field label="Price">
            <input type="number" value={price} onChange={(e) => setPrice(e.target.value)} style={{ ...styles.input, padding: "6px 10px", fontSize: 13 }} />
          </Field>
          <Field label="Down %">
            <input type="number" value={downPct} onChange={(e) => setDownPct(e.target.value)} style={{ ...styles.input, padding: "6px 10px", fontSize: 13 }} />
          </Field>
          <Field label="Rate %">
            <input type="number" step="0.125" value={rate} onChange={(e) => setRate(e.target.value)} style={{ ...styles.input, padding: "6px 10px", fontSize: 13 }} />
          </Field>
          <Field label="Years">
            <input type="number" value={years} onChange={(e) => setYears(e.target.value)} style={{ ...styles.input, padding: "6px 10px", fontSize: 13 }} />
          </Field>
          <Field label="Commission %">
            <input type="number" step="0.25" value={commissionPct} onChange={(e) => setCommissionPct(e.target.value)} style={{ ...styles.input, padding: "6px 10px", fontSize: 13 }} />
          </Field>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, borderTop: "1px solid var(--ink-line)", paddingTop: 12 }}>
          <CalcResult label="Down Payment" value={fmtMoney(downAmount)} />
          <CalcResult label="Loan Amount" value={fmtMoney(loanAmount)} />
          <CalcResult label="Monthly P&I" value={fmtMoney(monthlyPayment)} highlight />
          <CalcResult label="Commission" value={fmtMoney(commission)} highlight />
        </div>
      </div>
    </div>
  );
}
function CalcResult({ label, value, highlight }) {
  return (
    <div>
      <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)" }}>{label}</div>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 16, fontWeight: 500, color: highlight ? "var(--accent)" : "var(--ink)", fontVariantNumeric: "tabular-nums" }}>{value}</div>
    </div>
  );
}

// ─── Quick Contact Lookup Widget ─────────────────────────────────────────────
function ContactLookupWidget({ transactions, onOpen, futureListings = [], futureBuyers = [], vendors = [] }) {
  const [query, setQuery] = useState("");
  const [exporting, setExporting] = useState(false);

  // Flatten EVERY contact across transactions, vendors, future listings, and
  // future buyers. The widget uses this for both searching and CSV export.
  const allContacts = useMemo(() => {
    const list = [];

    // ─── Transaction contacts ───
    transactions.forEach(t => {
      const addr = t.address || "(no address)";
      (t.sellerContactsList || []).forEach(c => {
        if (c && (c.name || c.email || c.phone)) {
          list.push({
            name: c.name || t.sellerName || "",
            role: c.role ? `Seller · ${c.role}` : "Seller",
            phone: c.phone, email: c.email, company: "", txn: t, context: addr,
          });
        }
      });
      (t.buyerContactsList || []).forEach(c => {
        if (c && (c.name || c.email || c.phone)) {
          list.push({
            name: c.name || t.buyerName || "",
            role: c.role ? `Buyer · ${c.role}` : "Buyer",
            phone: c.phone, email: c.email, company: "", txn: t, context: addr,
          });
        }
      });
      if (t.sellerName && (!t.sellerContactsList || t.sellerContactsList.length === 0)) {
        list.push({ name: t.sellerName, role: "Seller", company: "", txn: t, context: addr });
      }
      if (t.buyerName && (!t.buyerContactsList || t.buyerContactsList.length === 0)) {
        list.push({ name: t.buyerName, role: "Buyer", company: "", txn: t, context: addr });
      }
      CONTACT_ROLES.forEach(role => {
        const c = t.contacts?.[role.key];
        if (c && c.name) list.push({
          name: c.name, role: role.label, company: c.company,
          phone: c.phone, email: c.email, txn: t, context: addr,
        });
      });
    });

    // ─── Vendors ───
    (vendors || []).forEach(v => {
      const data = v.data || v;
      if (data && data.name) {
        list.push({
          name: data.name,
          role: data.category ? `Vendor · ${data.category}` : "Vendor",
          company: data.company || "",
          phone: data.phone || "",
          email: data.email || "",
          txn: null,
          context: data.notes || "Vendor",
        });
      }
    });

    // ─── Future listings — owner contacts ───
    (futureListings || []).forEach(f => {
      const data = f.data || f;
      if (data && (data.ownerName || data.ownerPhone || data.ownerEmail)) {
        list.push({
          name: data.ownerName || "(unnamed owner)",
          role: "Future Listing Owner",
          company: "",
          phone: data.ownerPhone || "",
          email: data.ownerEmail || "",
          txn: null,
          context: data.address || "Future Listing",
        });
      }
    });

    // ─── Future buyers ───
    (futureBuyers || []).forEach(f => {
      const data = f.data || f;
      if (data && (data.name || data.phone || data.email)) {
        list.push({
          name: data.name || "(unnamed buyer)",
          role: "Future Buyer",
          company: "",
          phone: data.phone || "",
          email: data.email || "",
          txn: null,
          context: "Future Buyer",
        });
      }
    });

    return list;
  }, [transactions, vendors, futureListings, futureBuyers]);

  // CSV export — downloads every contact as a CSV file
  function downloadCSV() {
    setExporting(true);
    try {
      const esc = (v) => {
        const s = String(v == null ? "" : v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = ["Name", "Role", "Company", "Phone", "Email", "Context"];
      const rows = allContacts.map(c => [
        esc(c.name), esc(c.role), esc(c.company), esc(c.phone), esc(c.email), esc(c.context),
      ].join(","));
      const csv = header.join(",") + "\n" + rows.join("\n");
      // Trigger browser download
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const today = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `jct-contacts-${today}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      alert("Export failed: " + (e.message || e));
    } finally {
      setExporting(false);
    }
  }

  const q = query.trim().toLowerCase();
  const filtered = q
    ? allContacts.filter(c =>
        (c.name || "").toLowerCase().includes(q) ||
        (c.company || "").toLowerCase().includes(q) ||
        (c.phone || "").toLowerCase().includes(q) ||
        (c.email || "").toLowerCase().includes(q)
      ).slice(0, 8)
    : [];

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <h2 style={{ ...styles.sectionTitle, marginBottom: 0 }}>Quick Contact Lookup</h2>
        <button
          onClick={downloadCSV}
          disabled={exporting || allContacts.length === 0}
          title={allContacts.length === 0 ? "No contacts yet" : `Download ${allContacts.length} contact${allContacts.length === 1 ? "" : "s"} as CSV`}
          style={{
            ...styles.btn, ...styles.btnGhost,
            padding: "6px 12px", fontSize: 12,
            opacity: (exporting || allContacts.length === 0) ? 0.5 : 1,
          }}>
          <Download size={12} /> {exporting ? "Exporting…" : `Export CSV (${allContacts.length})`}
        </button>
      </div>
      <div style={{ ...styles.todoBoxCard, padding: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
          <Search size={14} style={{ color: "var(--ink-soft)" }} />
          <input type="text" placeholder="Search name, company, phone, email…"
            value={query} onChange={(e) => setQuery(e.target.value)}
            style={{ flex: 1, border: "none", background: "transparent", fontSize: 13, color: "var(--ink)", outline: "none" }} />
        </div>
        {q && (
          <div style={{ marginTop: 10, maxHeight: 240, overflowY: "auto" }}>
            {filtered.length === 0 ? (
              <div style={{ color: "var(--ink-soft)", fontSize: 13, fontStyle: "italic", padding: "8px 4px" }}>No matches.</div>
            ) : filtered.map((c, i) => (
              <div key={i} style={{ padding: "8px 4px", borderBottom: "1px solid var(--ink-line)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{c.name}</div>
                  <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)" }}>{c.role}</div>
                </div>
                {c.company && <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{c.company}</div>}
                <div style={{ display: "flex", gap: 10, marginTop: 4, flexWrap: "wrap" }}>
                  {c.phone && <a href={`tel:${c.phone}`} style={{ fontSize: 12, color: "var(--ink)", textDecoration: "none" }}>📞 {c.phone}</a>}
                  {c.email && <a href={`mailto:${c.email}`} style={{ fontSize: 12, color: "var(--ink)", textDecoration: "none" }}>✉ {c.email}</a>}
                </div>
                <button onClick={() => onOpen(c.txn)} style={{ background: "transparent", border: "none", color: "var(--accent)", fontSize: 11, cursor: "pointer", padding: "2px 0", marginTop: 4 }}>
                  → {c.context}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Habit / Streak Tracker Widget ───────────────────────────────────────────
// ─── Lead Check-Ins Widget ───────────────────────────────────────────────────
// Shows Future Listings + Future Buyers due for check-in within the next 7 days.
// When isCloud, reads from props (live). When local, reads from localStorage.
function CheckInsWidget({ futureListings, futureBuyers, isCloud, onGoToView }) {
  const [localFL, setLocalFL] = useState([]);
  const [localFB, setLocalFB] = useState([]);

  useEffect(() => {
    if (isCloud) return;
    const reload = () => {
      try { const v = localStorage.getItem(FUTURE_LISTINGS_KEY); setLocalFL(v ? JSON.parse(v) : []); } catch (e) { setLocalFL([]); }
      try { const v = localStorage.getItem(FUTURE_BUYERS_KEY); setLocalFB(v ? JSON.parse(v) : []); } catch (e) { setLocalFB([]); }
    };
    reload();
    // Poll occasionally so the widget reflects edits made in other tabs
    const interval = setInterval(reload, 3000);
    return () => clearInterval(interval);
  }, [isCloud]);

  const fl = isCloud ? (futureListings || []) : localFL;
  const fb = isCloud ? (futureBuyers || []) : localFB;
  const leads = getLeadsNeedingCheckIn(fl, fb, 7);

  return (
    <div>
      <div style={styles.sectionTitleRow}>
        <h2 style={styles.sectionTitle}>Check-Ins This Week</h2>
        {leads.length > 0 && (
          <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>{leads.length} due</div>
        )}
      </div>
      <div style={{ background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, overflow: "hidden" }}>
        {leads.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "var(--ink-soft)", fontSize: 13 }}>
            <CheckCircle2 size={18} style={{ color: "var(--ink-soft)", marginBottom: 6, opacity: 0.4 }} /><br/>
            All caught up — no check-ins due this week.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {leads.map(lead => {
              const isListing = lead._leadType === "futureListing";
              const title = isListing ? (lead.address || "(no address)") : (lead.name || "(no name)");
              const subtitle = isListing
                ? (lead.ownerName || "—")
                : (lead.lookingFor || "—");
              return (
                <button
                  key={lead.id}
                  onClick={() => onGoToView(isListing ? "futureListings" : "futureBuyers")}
                  style={{
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "10px 14px", border: "none",
                    borderBottom: "1px solid var(--ink-line)",
                    background: "transparent", textAlign: "left", cursor: "pointer",
                    width: "100%",
                  }}
                  data-urgent="true"
                >
                  <div style={{
                    width: 8, height: 8, borderRadius: "50%",
                    background: lead._status.kind === "overdue" || lead._status.kind === "today" ? "var(--accent)"
                              : lead._status.kind === "upcoming" ? "#a86b1f"
                              : "var(--ink-soft)",
                    flexShrink: 0,
                  }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontFamily: "var(--font-display)", fontSize: 14, fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {title}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {isListing ? "Future Listing" : "Future Buyer"} · {subtitle}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, fontWeight: 600, color: lead._status.color, whiteSpace: "nowrap" }}>
                    {lead._status.label}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function HabitsWidget({ isCloud, appSettings, updateSetting }) {
  const [localHabits, setLocalHabits] = useState([]);
  const [newHabitText, setNewHabitText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const todayISO = formatLocalDate(new Date());

  const habits = isCloud ? (appSettings?.habits || []) : localHabits;

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(HABITS_KEY); if (v) setLocalHabits(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);

  const saveHabits = (next) => {
    if (isCloud) {
      updateSetting && updateSetting("habits", next);
    } else {
      setLocalHabits(next);
      try { localStorage.setItem(HABITS_KEY, JSON.stringify(next)); } catch (e) {}
    }
  };

  const addHabit = () => {
    if (!newHabitText.trim()) return;
    saveHabits([...habits, { id: newId(), name: newHabitText.trim(), completedDates: [] }]);
    setNewHabitText("");
  };
  const removeHabit = (id) => saveHabits(habits.filter(h => h.id !== id));
  const toggleToday = (id) => saveHabits(habits.map(h => {
    if (h.id !== id) return h;
    const done = h.completedDates.includes(todayISO);
    return { ...h, completedDates: done ? h.completedDates.filter(d => d !== todayISO) : [...h.completedDates, todayISO] };
  }));

  const calcStreak = (dates) => {
    if (!dates || dates.length === 0) return 0;
    const sorted = [...dates].sort((a, b) => b.localeCompare(a));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let streak = 0;
    let cursor = new Date(today);
    for (const d of sorted) {
      const dDate = new Date(d + "T00:00:00");
      const diff = Math.round((cursor - dDate) / (1000 * 60 * 60 * 24));
      if (diff === 0) { streak++; cursor.setDate(cursor.getDate() - 1); }
      else if (diff === 1 && streak === 0) { /* yesterday but not today */ break; }
      else if (diff > 0) break;
    }
    return streak;
  };

  return (
    <div>
      <h2 style={styles.sectionTitle}>Habits</h2>
      <div style={styles.todoBoxCard}>
        <div style={styles.todoBoxBody}>
          {habits.length === 0 && (
            <div style={{ color: "var(--ink-soft)", fontSize: 13, fontStyle: "italic", padding: "8px 4px" }}>
              Add a habit to track your streak.
            </div>
          )}
          {habits.map(h => {
            const doneToday = h.completedDates.includes(todayISO);
            const streak = calcStreak(h.completedDates);
            return (
              <div key={h.id} style={styles.todoRow}>
                <button onClick={() => toggleToday(h.id)} style={styles.checkBtn}>
                  {doneToday
                    ? <CheckCircle2 size={16} style={{ color: "var(--accent)" }} />
                    : <Circle size={16} style={{ color: "var(--ink-soft)" }} />}
                </button>
                <div style={{ flex: 1, fontSize: 14, color: doneToday ? "var(--ink-soft)" : "var(--ink)" }}>
                  {h.name}
                </div>
                {streak > 0 && (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 12, fontWeight: 600, color: streak >= 7 ? "var(--accent)" : "var(--ink-soft)" }}>
                    🔥 {streak}
                  </div>
                )}
                <button onClick={() => removeHabit(h.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }}>
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
        <div style={styles.todoAddRow}>
          <input type="text" value={newHabitText} onChange={(e) => setNewHabitText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addHabit(); } }}
            placeholder="Add a habit (e.g. 5 cold calls)…"
            style={{ ...styles.input, padding: "7px 10px", fontSize: 13 }} />
          <button onClick={addHabit} disabled={!newHabitText.trim()}
            style={{ ...styles.btn, ...styles.btnPrimary, padding: "7px 12px", opacity: newHabitText.trim() ? 1 : 0.5 }}>
            <Plus size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

function greetingFor(d) {
  const h = d.getHours();
  if (h < 5)  return "Late night";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  if (h < 21) return "Good evening";
  return "Good evening";
}

function MiniStat({ label, value, highlight }) {
  return (
    <div style={{ ...styles.miniStat, ...(highlight ? styles.miniStatHighlight : {}) }}>
      <div style={{ fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", opacity: 0.7 }}>{label}</div>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 22, fontWeight: 500, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>{value}</div>
    </div>
  );
}

function TodoList({ title, items, onChange, placeholder }) {
  const [newText, setNewText] = useState("");
  const add = () => {
    if (!newText.trim()) return;
    onChange([...items, { id: newId(), text: newText.trim(), done: false, created: Date.now() }]);
    setNewText("");
  };
  const toggle = (id) => onChange(items.map(t => t.id === id ? { ...t, done: !t.done } : t));
  const remove = (id) => onChange(items.filter(t => t.id !== id));
  const clearDone = () => onChange(items.filter(t => !t.done));
  const doneCount = items.filter(t => t.done).length;

  return (
    <div style={styles.todoBoxCard}>
      <div style={styles.todoBoxHeader}>
        <h3 style={styles.todoBoxTitle}>{title}</h3>
        {doneCount > 0 && (
          <button onClick={clearDone} style={styles.todoClearBtn}>
            Clear {doneCount} done
          </button>
        )}
      </div>
      <div style={styles.todoBoxBody}>
        {items.length === 0 && (
          <div style={{ color: "var(--ink-soft)", fontSize: 13, fontStyle: "italic", padding: "8px 4px" }}>
            Nothing here yet.
          </div>
        )}
        {items.map(t => (
          <div key={t.id} style={styles.todoRow}>
            <button onClick={() => toggle(t.id)} style={styles.checkBtn}>
              {t.done
                ? <CheckCircle2 size={16} style={{ color: "var(--accent)" }} />
                : <Circle size={16} style={{ color: "var(--ink-soft)" }} />}
            </button>
            <div style={{ flex: 1, fontSize: 14, color: t.done ? "var(--ink-soft)" : "var(--ink)" }}>
              {t.text}
            </div>
            <button onClick={() => remove(t.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
      <div style={styles.todoAddRow}>
        <input
          type="text"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          placeholder={placeholder || "Add a to-do…"}
          style={{ ...styles.input, padding: "7px 10px", fontSize: 13 }}
        />
        <button onClick={add} disabled={!newText.trim()}
          style={{ ...styles.btn, ...styles.btnPrimary, padding: "7px 12px", opacity: newText.trim() ? 1 : 0.5 }}>
          <Plus size={12} />
        </button>
      </div>
    </div>
  );
}

function WeatherWidget({ data }) {
  if (!data) return <div style={styles.weatherBox}>—</div>;
  if (data.error) return null;
  const cur = data.current;
  const today = data.daily;
  if (!cur || !today) return null;
  const code = cur.weather_code;
  const emoji = weatherEmoji(code);
  return (
    <div style={styles.weatherBox}>
      <div style={{ fontSize: 32 }}>{emoji}</div>
      <div>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 500, lineHeight: 1 }}>
          {Math.round(cur.temperature_2m)}°
        </div>
        <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>
          {Math.round(today.temperature_2m_max[0])}° / {Math.round(today.temperature_2m_min[0])}°
          {today.precipitation_probability_max[0] > 20 && ` · ${today.precipitation_probability_max[0]}% rain`}
        </div>
        <div style={{ fontSize: 10, color: "var(--ink-soft)", marginTop: 2 }}>{HOME_LABEL}</div>
      </div>
    </div>
  );
}

function weatherEmoji(code) {
  if (code === 0) return "☀️";
  if (code <= 2) return "🌤️";
  if (code === 3) return "☁️";
  if (code >= 45 && code <= 48) return "🌫️";
  if (code >= 51 && code <= 67) return "🌧️";
  if (code >= 71 && code <= 77) return "❄️";
  if (code >= 80 && code <= 82) return "🌦️";
  if (code >= 95) return "⛈️";
  return "🌥️";
}

function QuickLaunch({ links, onChange, editing }) {
  const [newLink, setNewLink] = useState({ label: "", url: "", icon: "🔗" });
  const [draggedIdx, setDraggedIdx] = useState(null);
  // Tracks links whose favicon failed to load — falls back to emoji
  const [faviconFailed, setFaviconFailed] = useState({});

  const addLink = () => {
    if (!newLink.label.trim() || !newLink.url.trim()) return;
    let url = newLink.url.trim();
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    // If the user picked a custom emoji (not the default link icon),
    // start in emoji mode so their emoji actually shows. If they left the
    // default 🔗, use favicon mode so the site logo shows automatically.
    const icon = newLink.icon || "🔗";
    const iconMode = icon !== "🔗" ? "emoji" : "favicon";
    onChange([...links, { id: newId(), label: newLink.label.trim(), url, icon, iconMode, color: "#6b7585" }]);
    setNewLink({ label: "", url: "", icon: "🔗" });
  };
  const removeLink = (id) => onChange(links.filter(l => l.id !== id));
  // Cycles through: favicon → emoji (prompts for new emoji) → favicon
  const cycleIconMode = (id) => {
    const link = links.find(l => l.id === id);
    if (!link) return;
    if (link.iconMode === "favicon") {
      // Switch to emoji mode with current emoji
      onChange(links.map(l => l.id === id ? { ...l, iconMode: "emoji" } : l));
    } else {
      // Already in emoji mode — prompt for new emoji, or switch back to favicon on cancel
      const newEmoji = prompt("Enter an emoji (or leave blank to switch back to website logo):", link.icon || "🔗");
      if (newEmoji === null) return; // cancel
      if (newEmoji.trim() === "") {
        onChange(links.map(l => l.id === id ? { ...l, iconMode: "favicon" } : l));
      } else {
        onChange(links.map(l => l.id === id ? { ...l, icon: newEmoji, iconMode: "emoji" } : l));
      }
    }
  };

  const handleDragStart = (i) => setDraggedIdx(i);
  const handleDragOver = (e, i) => {
    e.preventDefault();
    if (draggedIdx === null || draggedIdx === i) return;
    const next = [...links];
    const [moved] = next.splice(draggedIdx, 1);
    next.splice(i, 0, moved);
    setDraggedIdx(i);
    onChange(next);
  };
  const handleDragEnd = () => setDraggedIdx(null);

  // Render a tile's icon — favicon image if iconMode is "favicon" and it hasn't failed,
  // otherwise the emoji. Both render into a same-sized 32x32 box so they line up
  // visually across tiles regardless of type.
  const renderIcon = (l) => {
    const box = {
      width: 32, height: 32,
      display: "flex", alignItems: "center", justifyContent: "center",
    };
    if (l.iconMode === "favicon" && !faviconFailed[l.id]) {
      const fav = faviconUrl(l.url);
      if (fav) {
        return (
          <div style={box}>
            <img
              src={fav}
              alt=""
              width={28} height={28}
              onError={() => setFaviconFailed(s => ({ ...s, [l.id]: true }))}
              style={{ objectFit: "contain", borderRadius: 6 }}
            />
          </div>
        );
      }
    }
    return <div style={{ ...box, fontSize: 28, lineHeight: 1 }}>{l.icon || "🔗"}</div>;
  };

  return (
    <div>
      <div style={styles.linkGrid}>
        {links.map((l, i) => (
          <div key={l.id}
            draggable={editing}
            onDragStart={() => handleDragStart(i)}
            onDragOver={(e) => handleDragOver(e, i)}
            onDragEnd={handleDragEnd}
            style={{ position: "relative" }}>
            <a href={l.url} target="_blank" rel="noopener noreferrer"
              style={{ ...styles.linkTile, cursor: editing ? "grab" : "pointer" }}
              onClick={(e) => { if (editing) e.preventDefault(); }}>
              {renderIcon(l)}
              <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink)", textAlign: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                {l.label}
              </div>
            </a>
            {editing && (
              <>
                <button
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); cycleIconMode(l.id); }}
                  onMouseDown={(e) => e.stopPropagation()}
                  draggable={false}
                  style={styles.linkIconToggleBtn}
                  title={l.iconMode === "favicon" ? "Switch to emoji" : "Change emoji or switch to website logo"}>
                  {l.iconMode === "favicon" ? "😀" : "🌐"}
                </button>
                <button
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); removeLink(l.id); }}
                  onMouseDown={(e) => e.stopPropagation()}
                  draggable={false}
                  style={styles.linkRemoveBtn} title="Remove">
                  <X size={10} />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {editing && (
        <div style={styles.linkAddRow}>
          <input type="text" placeholder="🔗"
            value={newLink.icon} onChange={(e) => setNewLink({ ...newLink, icon: e.target.value })}
            style={{ ...styles.input, padding: "7px 10px", fontSize: 18, width: 54, textAlign: "center" }}
            maxLength={8} title="Tap here and use your keyboard's emoji picker" />
          <input type="text" placeholder="Label (e.g. Zillow)"
            value={newLink.label} onChange={(e) => setNewLink({ ...newLink, label: e.target.value })}
            style={{ ...styles.input, padding: "7px 10px", fontSize: 13, flex: 1, minWidth: 100 }} />
          <input type="text" placeholder="URL"
            value={newLink.url} onChange={(e) => setNewLink({ ...newLink, url: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } }}
            style={{ ...styles.input, padding: "7px 10px", fontSize: 13, flex: 2, minWidth: 140 }} />
          <button onClick={addLink}
            disabled={!newLink.label.trim() || !newLink.url.trim()}
            style={{ ...styles.btn, ...styles.btnPrimary, padding: "7px 12px", opacity: (newLink.label.trim() && newLink.url.trim()) ? 1 : 0.5 }}>
            <Plus size={12} /> Add
          </button>
        </div>
      )}
      {editing && (
        <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 10, textAlign: "center" }}>
          Drag tiles to reorder · Click × to remove · "https://" added automatically
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// DASHBOARD
// ════════════════════════════════════════════════════════════════════════════
function Dashboard({ stats, transactions, onOpen, onUpdate }) {
  if (transactions.length === 0) {
    return (
      <div style={styles.welcomeCard}>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 32, color: "var(--ink)", marginBottom: 8 }}>
          Welcome.
        </div>
        <p style={{ color: "var(--ink-soft)", maxWidth: 480, lineHeight: 1.6 }}>
          Start by adding a listing you're selling or a buyer you have under contract.
          Drop in a signed contract PDF and Claude pre-fills the entire timeline for you.
        </p>
      </div>
    );
  }

  const urgent = stats.upcoming.filter(u => {
    const lead = u.milestone.reminderDays ?? DEFAULT_REMINDER_DAYS;
    return u.days <= Math.max(lead, 0);
  });

  return (
    <>
      {urgent.length > 0 && (
        <div style={styles.urgentBanner}>
          <div style={styles.urgentHeader}>
            <AlertTriangle size={16} />
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {urgent.length} {urgent.length === 1 ? "item needs" : "items need"} attention
              </div>
              <div style={{ fontSize: 12, opacity: 0.85, marginTop: 2 }}>
                Within each milestone's reminder window. Edit a milestone to change its lead time.
              </div>
            </div>
          </div>
          <div style={styles.urgentList}>
            {urgent.slice(0, 6).map((item, i) => (
              <button key={i} onClick={() => onOpen(item.txn)} style={styles.urgentItem} data-urgent="true">
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 2 }}>{item.milestone.label}</div>
                <div style={{ fontSize: 11, opacity: 0.9, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.txn.address || "(no address)"}
                </div>
                <div style={{ fontSize: 11, fontWeight: 600, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
                  {item.days < 0 ? `${Math.abs(item.days)}d overdue` :
                   item.days === 0 ? "Today" :
                   item.days === 1 ? "Tomorrow" : `${item.days} days`}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={styles.statsRow}>
        <StatCard label="Active Deals"      value={stats.active}                  accent={false} />
        <StatCard label="Listings"          value={stats.listings}                accent={false} />
        <StatCard label="Buyers"            value={stats.buyers}                  accent={false} />
        <StatCard label="Pipeline Value"    value={fmtMoney(stats.totalVolume)}   accent={true}  />
      </div>
      {stats.estCommission > 0 && (
        <div style={{ marginTop: 14, padding: "12px 18px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
          <Percent size={14} style={{ color: "var(--accent)" }} />
          <span style={{ color: "var(--ink-soft)" }}>Estimated commission from active pipeline:</span>
          <strong style={{ fontFamily: "var(--font-display)", fontSize: 18, color: "var(--ink)", fontVariantNumeric: "tabular-nums" }}>
            {fmtMoney(stats.estCommission)}
          </strong>
        </div>
      )}

      <section style={{ marginTop: 40 }}>
        <h2 style={styles.sectionTitle}><Clock size={16} /> Upcoming Deadlines</h2>
        {stats.upcoming.length === 0 ? (
          <div style={styles.emptyHint}>No deadlines in the next 30 days.</div>
        ) : (
          <div style={styles.deadlineList}>
            {stats.upcoming.slice(0, 14).map((item, i) => {
              const lead = item.milestone.reminderDays ?? DEFAULT_REMINDER_DAYS;
              const urgentItem = item.days <= Math.max(lead, 0);
              const overdue = item.days < 0;
              return (
                <button key={i} onClick={() => onOpen(item.txn)} style={styles.deadlineRow}>
                  <div style={{
                    ...styles.daysPill,
                    ...(overdue ? { background: "#a94d4d", color: "var(--paper)" } :
                       urgentItem ? { background: "var(--accent)", color: "var(--paper)" } :
                       { background: "var(--ink-line)", color: "var(--ink)" }),
                  }}>
                    {overdue ? `${Math.abs(item.days)}d late` :
                     item.days === 0 ? "Today" :
                     item.days === 1 ? "Tomorrow" : `${item.days}d`}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.milestone.label}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.txn.address || "(no address)"}
                      {item.txn.sellerName || item.txn.buyerName ? ` · ${lastName(item.txn.sellerName)}${item.txn.sellerName && item.txn.buyerName ? " → " : ""}${lastName(item.txn.buyerName)}` : ""}
                    </div>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ink-soft)", fontVariantNumeric: "tabular-nums" }}>
                    {fmtDate(item.milestone.date)}
                  </div>
                  <ChevronRight size={16} style={{ color: "var(--ink-soft)" }} />
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section style={{ marginTop: 40 }}>
        <h2 style={styles.sectionTitle}>All Transactions</h2>
        <div style={styles.cardGrid}>
          {(() => {
            // Sort: pending stage first, then active. Within each group, alphabetical by address.
            const sorted = transactions.slice().sort((a, b) => {
              const aPending = isPendingStage(a) ? 0 : 1;
              const bPending = isPendingStage(b) ? 0 : 1;
              if (aPending !== bPending) return aPending - bPending;
              return (a.address || "").localeCompare(b.address || "");
            });
            return sorted.map(t => <TransactionCard key={t.id} txn={t} onClick={() => onOpen(t)} onUpdate={onUpdate} />);
          })()}
        </div>
      </section>
    </>
  );
}

function StatCard({ label, value, accent }) {
  return (
    <div style={{ ...styles.statCard, ...(accent ? styles.statCardAccent : {}) }}>
      <div style={{ ...styles.statLabel, color: accent ? "rgba(250,248,243,0.7)" : "var(--ink-soft)" }}>{label}</div>
      <div style={{ ...styles.statValue, color: accent ? "var(--paper)" : "var(--ink)" }}>{value}</div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// TRANSACTION CARD
// ════════════════════════════════════════════════════════════════════════════
function TransactionCard({ txn, onClick, onUpdate }) {
  const status = STATUS_OPTIONS.find(s => s.value === txn.status) || STATUS_OPTIONS[0];
  const taskMilestones = txn.milestones.filter(m => !m.informational);
  const completedCount = taskMilestones.filter(m => m.complete).length;
  const totalCount = taskMilestones.length;
  const progressPct = totalCount > 0 ? (completedCount / totalCount) * 100 : 0;

  const nextMilestone = txn.milestones
    .filter(m => m.date && !m.complete && !m.informational)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  // Show full names — no last-name-only truncation. Long names wrap naturally.
  const partyLabel = txn.sellerName || txn.buyerName
    ? `${txn.sellerName || "—"} → ${txn.buyerName || "—"}`
    : "No parties yet";

  // Inline edit state — Parties only (Price and Expires can be edited from the
  // full transaction edit modal; inline pencils for those made the card busy).
  const [editMode, setEditMode] = useState(null); // null | "parties"
  const [draftSeller, setDraftSeller] = useState("");
  const [draftBuyer, setDraftBuyer] = useState("");
  const [saving, setSaving] = useState(false);

  const expMs = (txn.milestones || []).find(m => m.id === "expirationDate");
  const canInlineEdit = typeof onUpdate === "function";

  const stop = (e) => e.stopPropagation();

  // Which price field we're showing / editing: for an active listing (no
  // mutual acceptance yet) that's the asking price (listPrice); after the
  // deal goes pending, or for buyer transactions, it's the purchase price.
  const showAsking = txn.type === "listing" && !txn.contractDate;
  const priceLabel = showAsking ? "Asking" : "Price";
  const priceValue = showAsking ? txn.listPrice : txn.price;

  function startEdit(mode, e) {
    e.stopPropagation();
    if (mode === "parties") { setDraftSeller(txn.sellerName || ""); setDraftBuyer(txn.buyerName || ""); }
    setEditMode(mode);
  }
  function cancel(e) { e.stopPropagation(); setEditMode(null); }

  async function saveParties(e) {
    e.stopPropagation();
    setSaving(true);
    try {
      await onUpdate({ ...txn, sellerName: draftSeller.trim(), buyerName: draftBuyer.trim() });
      setEditMode(null);
    } catch (err) { alert("Save failed: " + (err.message || err)); }
    finally { setSaving(false); }
  }

  const pencilBtn = (mode) => canInlineEdit ? (
    <button type="button" onClick={(e) => startEdit(mode, e)}
      style={{
        background: "transparent", border: "none", padding: 3,
        cursor: "pointer", color: "var(--ink-soft)",
        display: "inline-flex", alignItems: "center",
        borderRadius: 4, marginLeft: 4, verticalAlign: "middle",
      }}
      title="Edit">
      <Edit3 size={11} />
    </button>
  ) : null;

  const editActions = { display: "flex", gap: 4, marginTop: 6, justifyContent: "flex-end" };
  const smallBtn = {
    padding: "4px 10px", borderRadius: 4, fontSize: 11, cursor: "pointer",
    border: "1px solid var(--ink-line)", background: "var(--paper)",
    color: "var(--ink)", fontFamily: "inherit",
  };
  const primaryBtn = { ...smallBtn, background: "var(--ink)", color: "var(--paper)", borderColor: "var(--ink)" };

  return (
    <div role="button" tabIndex={0} onClick={onClick}
         onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !editMode) { e.preventDefault(); onClick && onClick(); } }}
         style={{ ...styles.card, textAlign: "left", cursor: "pointer" }}
         data-card="true">
      <div style={styles.cardHeader}>
        <div style={{
          ...styles.typePill,
          ...(txn.type === "listing"
            ? { background: "var(--ink)", color: "var(--paper)" }
            : { background: "transparent", color: "var(--ink)", border: "1px solid var(--ink)" }),
        }}>
          {txn.type === "listing" ? "LISTING" : "BUYER"}
        </div>
        <div style={{ ...styles.statusDot, background: status.color }} title={status.label} />
      </div>

      <div style={styles.cardAddress}>
        {txn.address || <span style={{ color: "var(--ink-soft)" }}>No address</span>}
      </div>
      <div style={styles.cardCity}>{[txn.city, txn.state].filter(Boolean).join(", ") || "—"}</div>

      {/* Parties — stacked vertically so long names wrap in full */}
      <div style={{ padding: "6px 0", borderTop: "1px solid var(--ink-line)", fontSize: 13 }}>
        <div style={{ color: "var(--ink-soft)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span>Parties</span>
          {editMode !== "parties" && pencilBtn("parties")}
        </div>
        {editMode === "parties" ? (
          <div onClick={stop} style={{ marginTop: 6 }}>
            <input type="text" value={draftSeller} onChange={(e) => setDraftSeller(e.target.value)}
                   onClick={stop} placeholder="Seller name"
                   style={{ ...styles.input, padding: "6px 8px", fontSize: 13, width: "100%", marginBottom: 4 }} />
            <input type="text" value={draftBuyer} onChange={(e) => setDraftBuyer(e.target.value)}
                   onClick={stop} placeholder="Buyer name"
                   style={{ ...styles.input, padding: "6px 8px", fontSize: 13, width: "100%" }} />
            <div style={editActions}>
              <button onClick={cancel} style={smallBtn} disabled={saving}>Cancel</button>
              <button onClick={saveParties} style={primaryBtn} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            </div>
          </div>
        ) : (
          <div style={{ fontWeight: 500, lineHeight: 1.3, marginTop: 2, wordBreak: "break-word" }}>
            {partyLabel}
          </div>
        )}
      </div>

      <div style={styles.cardRow}>
        <span style={{ color: "var(--ink-soft)" }}>{priceLabel}</span>
        <span style={{ fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>{fmtMoney(priceValue)}</span>
      </div>

      {txn.closingDate && (
        <div style={styles.cardRow}>
          <span style={{ color: "var(--ink-soft)" }}>Closes</span>
          <span style={{ fontWeight: 500 }}>{fmtDateShort(txn.closingDate)}</span>
        </div>
      )}

      {/* Expires — listings only, display-only */}
      {txn.type === "listing" && expMs && expMs.date && (
        <div style={styles.cardRow}>
          <span style={{ color: "var(--ink-soft)" }}>Expires</span>
          <span style={{ fontWeight: 500 }}>{fmtDateShort(expMs.date)}</span>
        </div>
      )}

      {/* Property website link — listings only */}
      {txn.type === "listing" && txn.propertyWebsite && (
        <div style={{ padding: "6px 0", borderTop: "1px solid var(--ink-line)", fontSize: 13 }}>
          <a href={txn.propertyWebsite}
             target="_blank" rel="noopener noreferrer"
             onClick={(e) => e.stopPropagation()}
             style={{
               color: "var(--accent)", textDecoration: "none",
               display: "inline-flex", alignItems: "center", gap: 4,
               fontWeight: 500,
             }}>
            🔗 View property website
          </a>
        </div>
      )}

      <div style={{ marginTop: 14 }}>
        <div style={styles.progressTrack}>
          <div style={{ ...styles.progressBar, width: `${progressPct}%` }} />
        </div>
        <div style={styles.progressLabel}>
          <span>{completedCount} of {totalCount} milestones</span>
          {nextMilestone && (() => {
            const days = daysUntil(nextMilestone.date);
            const lead = nextMilestone.reminderDays ?? DEFAULT_REMINDER_DAYS;
            return (
              <span style={{ color: days !== null && days <= Math.max(lead, 0) ? "var(--accent)" : "var(--ink-soft)" }}>
                Next: {nextMilestone.label}{days !== null && days >= 0 ? ` · ${days}d` : ""}
              </span>
            );
          })()}
        </div>
      </div>
    </div>
  );
}

// ─── Closed photos cleanup ──────────────────────────────────────────────
// Shows total photo count + estimated size across all closed listings. One
// click deletes every photo from closed deals (keeps NWMLS printouts and
// other documents). Deletes from Supabase Storage AND from the transaction's
// documents array.
function ClosedPhotoCleanupButton({ transactions, onUpdate }) {
  const [cleaning, setCleaning] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });

  // Count photos and estimate size across all closed listings
  const stats = useMemo(() => {
    let count = 0;
    let bytes = 0;
    for (const t of transactions) {
      for (const d of (t.documents || [])) {
        if (d.section === "photo") {
          count++;
          bytes += d.size || 0;
        }
      }
    }
    return { count, bytes };
  }, [transactions]);

  if (stats.count === 0) return null;

  const handleCleanup = async () => {
    const msg = `Delete all ${stats.count} photos from your closed listings? This will free about ${formatFileSize(stats.bytes)} of storage.\n\nNWMLS printouts and other documents will be kept.\n\nThis cannot be undone.`;
    if (!confirm(msg)) return;

    setCleaning(true);
    const total = stats.count;
    setProgress({ current: 0, total });
    let done = 0;

    try {
      for (const t of transactions) {
        const photoDocs = (t.documents || []).filter(d => d.section === "photo");
        if (photoDocs.length === 0) continue;

        // Delete each photo blob from Supabase Storage first
        for (const doc of photoDocs) {
          const docWasCloud = doc.cloud === true || doc.cloud === undefined;
          try {
            await removeDocumentBlob(doc.id, docWasCloud);
          } catch (e) {
            console.error("Failed to delete blob for", doc.id, e);
          }
          done++;
          setProgress({ current: done, total });
        }

        // Then update the transaction with photos removed
        const remaining = (t.documents || []).filter(d => d.section !== "photo");
        await onUpdate({ ...t, documents: remaining });
      }
      alert(`✓ Done — ${total} photos removed. Storage will update in your Supabase dashboard shortly.`);
    } catch (e) {
      alert(`Cleanup partially failed: ${e.message}\n\nSome photos may not have been removed. Try again or clean up manually.`);
    } finally {
      setCleaning(false);
      setProgress({ current: 0, total: 0 });
    }
  };

  return (
    <div style={{
      marginBottom: 20, padding: "12px 16px",
      background: "var(--paper-soft)",
      border: "1px solid var(--ink-line)",
      borderRadius: 10,
      display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
    }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)", marginBottom: 2 }}>
          📦 Storage cleanup available
        </div>
        <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
          {stats.count} photo{stats.count === 1 ? "" : "s"} across closed listings — ~{formatFileSize(stats.bytes)} of storage.
          NWMLS printouts and documents stay.
        </div>
      </div>
      <button
        onClick={handleCleanup}
        disabled={cleaning}
        style={{
          padding: "10px 16px", borderRadius: 6, border: "none",
          background: cleaning ? "var(--ink-soft)" : "var(--accent)",
          color: "#fff", fontSize: 13, fontWeight: 500,
          cursor: cleaning ? "default" : "pointer",
          display: "flex", alignItems: "center", gap: 6,
        }}
      >
        {cleaning
          ? <><Loader2 size={14} className="spin" /> Deleting {progress.current}/{progress.total}…</>
          : <><Trash2 size={14} /> Clean up photos</>}
      </button>
    </div>
  );
}

function EmptyState({ type, onCreate }) {
  if (type === "closed") {
    return (
      <div style={styles.welcomeCard}>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
          No closed transactions yet.
        </div>
        <p style={{ color: "var(--ink-soft)", marginBottom: 20 }}>
          Deals marked sold or completed will appear here as a permanent archive.
        </p>
      </div>
    );
  }
  if (type === "buyers") {
    return (
      <div style={styles.welcomeCard}>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
          No pending transactions.
        </div>
        <p style={{ color: "var(--ink-soft)", marginBottom: 20 }}>
          Transactions under contract appear here. Click "Transfer to Pending" on an active transaction to move it here.
        </p>
      </div>
    );
  }
  // Default — Active Transactions
  return (
    <div style={styles.welcomeCard}>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
        Nothing here yet.
      </div>
      <p style={{ color: "var(--ink-soft)", marginBottom: 20 }}>Add your first listing to start tracking it.</p>
      <button onClick={onCreate} style={{ ...styles.btn, ...styles.btnPrimary }}>
        <Plus size={14} /> New Listing
      </button>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// LEAD CHECK-IN — shared logic for Future Listings + Future Buyers
// Cadence-based reminders with auto-rolling next-check-in date.
// ════════════════════════════════════════════════════════════════════════════

const CHECK_IN_CADENCE_OPTIONS = [
  { value: 0, label: "No reminder" },
  { value: 7, label: "Every week" },
  { value: 14, label: "Every 2 weeks" },
  { value: 30, label: "Every month" },
  { value: 60, label: "Every 2 months" },
  { value: 90, label: "Every 3 months" },
  { value: 180, label: "Every 6 months" },
];

// Days between two YYYY-MM-DD strings (positive if a is before b)
function daysBetween(aIso, bIso) {
  if (!aIso || !bIso) return null;
  const a = new Date(aIso + "T00:00:00");
  const b = new Date(bIso + "T00:00:00");
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

// Add N days to an ISO date string — uses the addDays() helper defined above
function recalcNextCheckIn(lead) {
  if (!lead.checkInCadenceDays || lead.checkInCadenceDays <= 0) {
    return { ...lead, nextCheckIn: "" };
  }
  const base = lead.lastCheckIn || formatLocalDate(new Date(lead.createdAt || Date.now()));
  return { ...lead, nextCheckIn: addDays(base, lead.checkInCadenceDays) };
}

// Status of a check-in: returns { kind, daysOff, label, color }.
// kind: 'none' | 'upcoming' | 'today' | 'overdue'
function checkInStatus(lead) {
  if (!lead.checkInCadenceDays || !lead.nextCheckIn) {
    return { kind: "none", daysOff: null, label: "", color: "" };
  }
  const today = formatLocalDate(new Date());
  const days = daysBetween(today, lead.nextCheckIn);
  if (days === null) return { kind: "none", daysOff: null, label: "", color: "" };
  if (days < 0) {
    const abs = Math.abs(days);
    return { kind: "overdue", daysOff: days, label: `${abs} day${abs === 1 ? "" : "s"} overdue`, color: "var(--accent)" };
  }
  if (days === 0) {
    return { kind: "today", daysOff: 0, label: "Check in today", color: "var(--accent)" };
  }
  if (days <= 3) {
    return { kind: "upcoming", daysOff: days, label: `Check in ${days} day${days === 1 ? "" : "s"}`, color: "#a86b1f" };
  }
  return { kind: "scheduled", daysOff: days, label: `Check in ${fmtDateShort(lead.nextCheckIn)}`, color: "var(--ink-soft)" };
}

// Small status pill shown on lead cards + the home widget
function CheckInPill({ lead, compact }) {
  const status = checkInStatus(lead);
  if (status.kind === "none") return null;
  const bgByKind = {
    overdue: "rgba(196, 96, 47, 0.12)",
    today: "rgba(196, 96, 47, 0.08)",
    upcoming: "rgba(168, 107, 31, 0.08)",
    scheduled: "var(--paper-soft)",
  };
  return (
    <div style={{
      display: "inline-flex", alignItems: "center", gap: 4,
      padding: compact ? "2px 6px" : "3px 8px",
      borderRadius: 4,
      background: bgByKind[status.kind] || "var(--paper-soft)",
      color: status.color,
      fontSize: compact ? 10 : 11,
      fontWeight: 600,
      letterSpacing: "0.02em",
    }}>
      {status.kind === "overdue" || status.kind === "today" ? "🔴" : status.kind === "upcoming" ? "🟡" : "🟢"}
      <span>{status.label}</span>
    </div>
  );
}

// Returns all leads (from Future Listings + Future Buyers, local OR cloud)
// that have a check-in due within the next N days OR are overdue.
function getLeadsNeedingCheckIn(futureListings, futureBuyers, windowDays = 7) {
  const all = [];
  futureListings.forEach(l => {
    const status = checkInStatus(l);
    if (status.kind === "overdue" || status.kind === "today" || (status.kind === "upcoming" && status.daysOff <= windowDays) ||
        (status.kind === "scheduled" && status.daysOff <= windowDays)) {
      all.push({ ...l, _leadType: "futureListing", _status: status });
    }
  });
  futureBuyers.forEach(b => {
    const status = checkInStatus(b);
    if (status.kind === "overdue" || status.kind === "today" || (status.kind === "upcoming" && status.daysOff <= windowDays) ||
        (status.kind === "scheduled" && status.daysOff <= windowDays)) {
      all.push({ ...b, _leadType: "futureBuyer", _status: status });
    }
  });
  // Sort: overdue first (most overdue at top), then today, then upcoming by date
  return all.sort((a, b) => {
    const aDays = a._status.daysOff;
    const bDays = b._status.daysOff;
    if (aDays === null) return 1;
    if (bDays === null) return -1;
    return aDays - bDays;
  });
}

// The "Check in" panel rendered inside the lead's edit modal. Includes the
// cadence picker, "I checked in today" button, and history.
function CheckInPanel({ lead, onChange }) {
  const [showNote, setShowNote] = useState(false);
  const [note, setNote] = useState("");

  const updateCadence = (cadenceDays) => {
    const next = recalcNextCheckIn({ ...lead, checkInCadenceDays: cadenceDays });
    onChange(next);
  };

  const recordCheckIn = (withNote) => {
    const today = formatLocalDate(new Date());
    const entry = { id: newId(), date: today, note: withNote || "" };
    const history = [entry, ...(lead.checkInHistory || [])];
    const updated = recalcNextCheckIn({ ...lead, lastCheckIn: today, checkInHistory: history });
    onChange(updated);
    setShowNote(false);
    setNote("");
  };

  const removeHistoryEntry = (id) => {
    if (!confirm("Remove this check-in entry?")) return;
    onChange({ ...lead, checkInHistory: (lead.checkInHistory || []).filter(h => h.id !== id) });
  };

  const status = checkInStatus(lead);

  return (
    <div style={{ marginTop: 4 }}>
      <div style={{ background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
          <div style={{ fontSize: 12, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 600 }}>
            Check-in cadence
          </div>
          {status.kind !== "none" && <CheckInPill lead={lead} />}
        </div>

        <select
          value={lead.checkInCadenceDays || 0}
          onChange={(e) => updateCadence(parseInt(e.target.value, 10))}
          style={{ ...styles.input, padding: "7px 10px", fontSize: 13 }}
        >
          {CHECK_IN_CADENCE_OPTIONS.map(opt => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>

        {lead.checkInCadenceDays > 0 && (
          <div style={{ marginTop: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                onClick={() => recordCheckIn("")}
                style={{ ...styles.btn, ...styles.btnPrimary, padding: "8px 14px", fontSize: 13 }}
                title="Mark check-in done; auto-rolls next-check-in date forward"
              >
                <CheckCircle2 size={13} /> Checked in today
              </button>
              <button
                onClick={() => setShowNote(!showNote)}
                style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 12px", fontSize: 12 }}
              >
                + with note
              </button>
              {lead.lastCheckIn && (
                <span style={{ fontSize: 11, color: "var(--ink-soft)", marginLeft: "auto" }}>
                  Last: {fmtDate(lead.lastCheckIn)}
                </span>
              )}
            </div>
            {showNote && (
              <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); recordCheckIn(note); } }}
                  placeholder="What was discussed?"
                  style={{ ...styles.input, padding: "7px 10px", fontSize: 13 }}
                  autoFocus
                />
                <button
                  onClick={() => recordCheckIn(note)}
                  style={{ ...styles.btn, ...styles.btnPrimary, padding: "7px 14px", fontSize: 12 }}
                >
                  Save
                </button>
              </div>
            )}
          </div>
        )}

        {(lead.checkInHistory || []).length > 0 && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--ink-line)" }}>
            <div style={{ fontSize: 11, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 600, marginBottom: 6 }}>
              Check-in history
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflowY: "auto" }}>
              {(lead.checkInHistory || []).map(h => (
                <div key={h.id} style={{ display: "flex", gap: 10, padding: "6px 8px", background: "var(--paper)", borderRadius: 6, alignItems: "flex-start" }}>
                  <div style={{ fontSize: 11, color: "var(--ink-soft)", whiteSpace: "nowrap", paddingTop: 2, minWidth: 70 }}>
                    {fmtDateShort(h.date)}
                  </div>
                  <div style={{ flex: 1, fontSize: 13, color: "var(--ink)" }}>
                    {h.note || <span style={{ color: "var(--ink-soft)", fontStyle: "italic" }}>(no note)</span>}
                  </div>
                  <button onClick={() => removeHistoryEntry(h.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 2, cursor: "pointer" }}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// FUTURE LISTINGS — properties you might list (lead pipeline before contract)
// ════════════════════════════════════════════════════════════════════════════
const FUTURE_LISTINGS_KEY = "jct_future_listings";

function FutureListingCountBadge() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () => {
      try {
        const v = localStorage.getItem(FUTURE_LISTINGS_KEY);
        setCount(v ? JSON.parse(v).length : 0);
      } catch (e) { setCount(0); }
    };
    update();
    window.addEventListener("storage", update);
    const interval = setInterval(update, 2000);
    return () => { window.removeEventListener("storage", update); clearInterval(interval); };
  }, []);
  return count > 0 ? <span style={styles.tabCount}>{count}</span> : null;
}

const PROPERTY_TYPE_OPTIONS = [
  "Single Family",
  "Condo",
  "Townhome",
  "Manufactured",
  "Land",
  "Multi-family",
  "Other",
];

function newFutureListing() {
  return {
    id: `fl_${newId()}`,
    address: "", city: "", state: "WA", zip: "",
    ownerName: "", ownerPhone: "", ownerEmail: "",
    referredBy: "",
    estimatedPrice: "",      // single estimate (back-compat)
    estimatedPriceLow: "",   // range low end (optional)
    estimatedPriceHigh: "",  // range high end (optional)
    targetListDate: "",
    // Property details — all optional. Strings to allow blank vs 0.
    parcelNumber: "",
    propertyType: "",      // Single Family, Condo, Townhome, Manufactured, Land, Multi-family
    yearBuilt: "",
    beds: "",
    baths: "",             // allow decimals like "2.5"
    sqft: "",              // living area
    lotSize: "",           // raw number
    lotUnit: "sqft",       // "sqft" or "acres"
    notes: "",
    checkInCadenceDays: 0,   // 0 = no auto-reminders
    lastCheckIn: "",          // ISO date of most recent check-in
    nextCheckIn: "",          // ISO date (calculated from lastCheckIn + cadence, or manual override)
    checkInHistory: [],       // [{ id, date, note }]
    createdAt: new Date().toISOString(),
  };
}

function FutureListings({ onConvertToListing, cloudItems, onCloudSave, onCloudRemove, isCloud }) {
  const [localItems, setLocalItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const items = isCloud ? cloudItems : localItems;
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(FUTURE_LISTINGS_KEY); if (v) setLocalItems(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);
  useEffect(() => {
    if (isCloud || !loaded) return;
    try { localStorage.setItem(FUTURE_LISTINGS_KEY, JSON.stringify(localItems)); } catch (e) {}
  }, [localItems, isCloud, loaded]);

  const saveItem = async (item) => {
    if (isCloud) {
      await onCloudSave(item);
    } else {
      const exists = localItems.find(i => i.id === item.id);
      setLocalItems(exists ? localItems.map(i => i.id === item.id ? item : i) : [...localItems, item]);
    }
    setEditing(null);
  };
  const removeItem = async (id) => {
    if (!confirm("Remove this future listing?")) return;
    if (isCloud) {
      await onCloudRemove(id);
    } else {
      setLocalItems(localItems.filter(i => i.id !== id));
    }
    setEditing(null);
  };
  const convertToListing = async (item) => {
    if (!confirm("Convert this to an Active Transaction? The card will be removed from Future Listings and moved to Active Transactions.")) return;

    // Pack any property details into the converted listing's notes so the info
    // isn't lost. Property detail fields live only on Future Listings.
    const detailLines = [];
    if (item.propertyType) detailLines.push(`Type: ${item.propertyType}`);
    if (item.parcelNumber) detailLines.push(`Parcel #: ${item.parcelNumber}`);
    if (item.yearBuilt) detailLines.push(`Year built: ${item.yearBuilt}`);
    if (item.beds) detailLines.push(`Beds: ${item.beds}`);
    if (item.baths) detailLines.push(`Baths: ${item.baths}`);
    if (item.sqft) detailLines.push(`Living sqft: ${item.sqft}`);
    if (item.lotSize) detailLines.push(`Lot: ${item.lotSize} ${item.lotUnit || "sqft"}`);

    const oldNotesLine = item.notes ? `\n\nFrom Future Listings: ${item.notes}` : "";
    const detailsLine = detailLines.length ? `\n\nProperty details:\n${detailLines.join("\n")}` : "";
    const combinedNotes = (detailsLine + oldNotesLine).trim();

    // Remove the future listing entry — the info is being transferred, not copied
    try {
      if (isCloud) {
        await onCloudRemove(item.id);
      } else {
        setLocalItems(prev => {
          const next = prev.filter(i => i.id !== item.id);
          try { localStorage.setItem(FUTURE_LISTINGS_KEY, JSON.stringify(next)); } catch (e) {}
          return next;
        });
      }
    } catch (e) {
      console.error("Couldn't remove future listing:", e);
    }
    setEditing(null);

    const sellerContactsList = (item.ownerPhone || item.ownerEmail)
      ? [{
          id: newId(), role: "Primary",
          name: item.ownerName || "",
          email: item.ownerEmail || "",
          phone: item.ownerPhone || "",
        }]
      : [];
    // If Jesse entered a price range, seed the real listing with the midpoint
    // of that range; otherwise use the single estimate. Jesse can always
    // change the final list price on the transaction itself.
    let listPrice = item.estimatedPrice;
    const lo = Number(item.estimatedPriceLow);
    const hi = Number(item.estimatedPriceHigh);
    if (lo > 0 && hi > 0) listPrice = String(Math.round((lo + hi) / 2));
    else if (lo > 0) listPrice = String(lo);
    else if (hi > 0) listPrice = String(hi);
    onConvertToListing({
      address: item.address, city: item.city, state: item.state, zip: item.zip,
      sellerName: item.ownerName,
      sellerContactsList,
      listPrice,
      notes: combinedNotes,
      prelistChecklist: item.prelistChecklist || [],
    });
  };

  const filtered = search.trim()
    ? items.filter(i => {
        const q = search.toLowerCase();
        return (i.address || "").toLowerCase().includes(q) ||
               (i.ownerName || "").toLowerCase().includes(q) ||
               (i.city || "").toLowerCase().includes(q);
      })
    : items;

  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 24, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={styles.eyebrow}>Lead Pipeline</div>
          <h1 style={{ ...styles.title, fontSize: 32 }}>Future Listings</h1>
          <div style={{ fontSize: 13, color: "var(--ink-soft)", marginTop: 4 }}>
            Properties you're working on listing — keep tabs on owner conversations before they sign.
          </div>
        </div>
        <button onClick={() => setEditing(newFutureListing())} style={{ ...styles.btn, ...styles.btnPrimary }}>
          <Plus size={14} /> Add Future Listing
        </button>
      </div>

      {items.length > 0 && (
        <div style={styles.searchBar}>
          <Search size={16} style={{ color: "var(--ink-soft)" }} />
          <input type="text" placeholder="Search by address, owner, or city…"
            value={search} onChange={(e) => setSearch(e.target.value)} style={styles.searchInput} />
        </div>
      )}

      {items.length === 0 ? (
        <div style={styles.welcomeCard}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
            No future listings yet.
          </div>
          <p style={{ color: "var(--ink-soft)", marginBottom: 20, maxWidth: 420, lineHeight: 1.6 }}>
            Track properties before they're under contract — leads from door-knocking, expired listings, referrals, FSBOs you're courting.
          </p>
          <button onClick={() => setEditing(newFutureListing())} style={{ ...styles.btn, ...styles.btnPrimary }}>
            <Plus size={14} /> Add Future Listing
          </button>
        </div>
      ) : (
        <div style={styles.cardGrid}>
          {filtered.map(item => (
            <button key={item.id} onClick={() => setEditing(item)} style={styles.card} data-card="true">
              <div style={styles.cardHeader}>
                <div style={{ ...styles.typePill, background: "transparent", color: "var(--ink-soft)", border: "1px dashed var(--ink-line)" }}>
                  FUTURE
                </div>
                <CheckInPill lead={item} compact />
              </div>
              <div style={styles.cardAddress}>
                {item.address || <span style={{ color: "var(--ink-soft)" }}>No address</span>}
              </div>
              <div style={styles.cardCity}>{[item.city, item.state].filter(Boolean).join(", ") || "—"}</div>
              {(item.beds || item.baths || item.sqft || item.propertyType) && (
                <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 8, marginTop: -4 }}>
                  {[
                    item.beds && `${item.beds} bd`,
                    item.baths && `${item.baths} ba`,
                    item.sqft && `${Number(item.sqft).toLocaleString()} sqft`,
                    item.propertyType,
                  ].filter(Boolean).join(" · ")}
                </div>
              )}
              <div style={styles.cardRow}>
                <span style={{ color: "var(--ink-soft)" }}>Owner</span>
                <span style={{ fontWeight: 500 }}>{item.ownerName || "—"}</span>
              </div>
              {(item.estimatedPriceLow || item.estimatedPriceHigh || item.estimatedPrice) && (
                <div style={styles.cardRow}>
                  <span style={{ color: "var(--ink-soft)" }}>Est. Price</span>
                  <span style={{ fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>
                    {(item.estimatedPriceLow && item.estimatedPriceHigh)
                      ? `${fmtMoney(item.estimatedPriceLow)} – ${fmtMoney(item.estimatedPriceHigh)}`
                      : fmtMoney(item.estimatedPriceLow || item.estimatedPriceHigh || item.estimatedPrice)}
                  </span>
                </div>
              )}
              {item.targetListDate && (
                <div style={styles.cardRow}>
                  <span style={{ color: "var(--ink-soft)" }}>Target</span>
                  <span style={{ fontWeight: 500 }}>{fmtDateShort(item.targetListDate)}</span>
                </div>
              )}
              {item.notes && (
                <div style={{ marginTop: 10, fontSize: 12, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
                  {item.notes}
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {editing && (
        <FutureListingModal
          item={editing}
          onClose={() => setEditing(null)}
          onSave={saveItem}
          onRemove={() => removeItem(editing.id)}
          onConvert={() => convertToListing(editing)}
          isNew={!items.find(i => i.id === editing.id)}
        />
      )}
    </>
  );
}

function FutureListingModal({ item, onClose, onSave, onRemove, onConvert, isNew }) {
  // If the record has a low/high from an earlier save, open directly in range
  // mode so Jesse doesn't have to re-check the box to see his values.
  const [form, setForm] = useState({
    ...item,
    priceIsRange: !!(item.priceIsRange || item.estimatedPriceLow || item.estimatedPriceHigh),
  });
  const update = (field, value) => setForm({ ...form, [field]: value });
  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Future Listing</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--ink)" }}>
              {isNew ? "New Future Listing" : "Edit Future Listing"}
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          <FormSection title="Property" icon={Home}>
            <Field label="Street Address" full>
              <input type="text" value={form.address} onChange={(e) => update("address", e.target.value)} style={styles.input} />
            </Field>
            <Field label="City"><input type="text" value={form.city} onChange={(e) => update("city", e.target.value)} style={styles.input} /></Field>
            <Field label="State"><input type="text" value={form.state} onChange={(e) => update("state", e.target.value)} style={styles.input} maxLength={2} /></Field>
            <Field label="ZIP"><input type="text" value={form.zip} onChange={(e) => update("zip", e.target.value)} style={styles.input} /></Field>
            <Field label={form.priceIsRange ? "Estimated Price Range" : "Estimated List Price"} full>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-soft)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={!!form.priceIsRange}
                    onChange={(e) => {
                      const on = e.target.checked;
                      if (on) {
                        // Switching to range: seed low with the single estimate
                        setForm({ ...form, priceIsRange: true, estimatedPriceLow: form.estimatedPriceLow || form.estimatedPrice || "" });
                      } else {
                        // Switching back to single: seed single with low or midpoint
                        const lo = Number(form.estimatedPriceLow);
                        const hi = Number(form.estimatedPriceHigh);
                        let single = form.estimatedPrice;
                        if (lo > 0 && hi > 0) single = String(Math.round((lo + hi) / 2));
                        else if (lo > 0) single = String(lo);
                        else if (hi > 0) single = String(hi);
                        setForm({ ...form, priceIsRange: false, estimatedPrice: single });
                      }
                    }}
                  />
                  Use a price range
                </label>
              </div>
              {form.priceIsRange ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="number" value={form.estimatedPriceLow} onChange={(e) => update("estimatedPriceLow", e.target.value)} style={styles.input} placeholder="Low  (e.g. 475000)" />
                  <span style={{ color: "var(--ink-soft)" }}>–</span>
                  <input type="number" value={form.estimatedPriceHigh} onChange={(e) => update("estimatedPriceHigh", e.target.value)} style={styles.input} placeholder="High (e.g. 525000)" />
                </div>
              ) : (
                <input type="number" value={form.estimatedPrice} onChange={(e) => update("estimatedPrice", e.target.value)} style={styles.input} placeholder="500000" />
              )}
            </Field>
            <Field label="Target List Date">
              <input type="date" value={form.targetListDate} onChange={(e) => update("targetListDate", e.target.value)} style={styles.input} />
            </Field>
          </FormSection>

          <FormSection title="Owner / Contact" icon={UserCircle2}>
            <Field label="Owner Name" full>
              <input type="text" value={form.ownerName} onChange={(e) => update("ownerName", e.target.value)} style={styles.input} />
            </Field>
            <Field label="Phone"><input type="tel" value={form.ownerPhone} onChange={(e) => update("ownerPhone", e.target.value)} style={styles.input} /></Field>
            <Field label="Email"><input type="email" value={form.ownerEmail} onChange={(e) => update("ownerEmail", e.target.value)} style={styles.input} /></Field>
            <Field label="Referred By" full>
              <input type="text" value={form.referredBy} onChange={(e) => update("referredBy", e.target.value)} style={styles.input} placeholder="Past client, door-knock, expired listing, referral source…" />
            </Field>
          </FormSection>

          <FormSection title="Property Details" icon={Home}>
            <Field label="Property Type">
              <select value={form.propertyType} onChange={(e) => update("propertyType", e.target.value)} style={styles.input}>
                <option value="">—</option>
                {PROPERTY_TYPE_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
              </select>
            </Field>
            <Field label="Parcel #">
              <input type="text" value={form.parcelNumber} onChange={(e) => update("parcelNumber", e.target.value)} style={styles.input} placeholder="e.g. 12345-678-901" />
            </Field>
            <Field label="Year Built">
              <input type="number" value={form.yearBuilt} onChange={(e) => update("yearBuilt", e.target.value)} style={styles.input} placeholder="1998" min="1700" max="2100" />
            </Field>
            <Field label="Living Sqft">
              <input type="number" value={form.sqft} onChange={(e) => update("sqft", e.target.value)} style={styles.input} placeholder="1850" min="0" />
            </Field>
            <Field label="Beds">
              <input type="number" value={form.beds} onChange={(e) => update("beds", e.target.value)} style={styles.input} placeholder="3" min="0" max="20" />
            </Field>
            <Field label="Baths">
              <input type="number" value={form.baths} onChange={(e) => update("baths", e.target.value)} style={styles.input} placeholder="2.5" min="0" max="20" step="0.5" />
            </Field>
            <Field label="Lot Size" full>
              <div style={{ display: "flex", gap: 8 }}>
                <input type="number" value={form.lotSize} onChange={(e) => update("lotSize", e.target.value)} style={{ ...styles.input, flex: 1 }} placeholder="7500" min="0" step="0.01" />
                <select value={form.lotUnit || "sqft"} onChange={(e) => update("lotUnit", e.target.value)} style={{ ...styles.input, width: 100 }}>
                  <option value="sqft">sqft</option>
                  <option value="acres">acres</option>
                </select>
              </div>
            </Field>
          </FormSection>

          <FormSection title="Notes" icon={FileText}>
            <Field full>
              <textarea value={form.notes} onChange={(e) => update("notes", e.target.value)}
                style={{ ...styles.input, minHeight: 100, resize: "vertical", fontFamily: "var(--font-body)" }}
                placeholder="Conversation notes, follow-up needs, hesitations, what they want, comp info, anything…" />
            </Field>
          </FormSection>

          <FormSection title="Check-In Reminders" icon={Bell}>
            <Field full>
              <CheckInPanel lead={form} onChange={setForm} />
            </Field>
          </FormSection>

          {/* Pre-listing checklist — same feature as on active transactions.
              Transfers to the new transaction on conversion. */}
          <ChecklistSection
            title="Pre-Listing Checklist"
            icon={CheckCircle2}
            items={form.prelistChecklist || []}
            onChange={(items) => update("prelistChecklist", items)}
            templates={loadPrelistTemplates()}
            onApplyTemplate={(t) => update("prelistChecklist",
              t.items.map(text => ({ id: newId(), text, done: false })))}
          />
        </div>
        <div style={styles.modalFooter}>
          {!isNew && (
            <button onClick={onRemove} style={{ ...styles.btn, ...styles.btnDanger }}>
              <Trash2 size={14} /> Remove
            </button>
          )}
          <div style={{ flex: 1 }} />
          {!isNew && (
            <button onClick={onConvert} style={{ ...styles.btn, ...styles.btnGhost }}>
              <ChevronRight size={14} /> Convert to Listing
            </button>
          )}
          <button onClick={() => onSave(form)} style={{ ...styles.btn, ...styles.btnPrimary }}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// FUTURE BUYERS — prospective buyers with criteria, lender, financing
// ════════════════════════════════════════════════════════════════════════════
const FUTURE_BUYERS_KEY = "jct_future_buyers";

function FutureBuyerCountBadge() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () => {
      try {
        const v = localStorage.getItem(FUTURE_BUYERS_KEY);
        setCount(v ? JSON.parse(v).length : 0);
      } catch (e) { setCount(0); }
    };
    update();
    window.addEventListener("storage", update);
    const interval = setInterval(update, 2000);
    return () => { window.removeEventListener("storage", update); clearInterval(interval); };
  }, []);
  return count > 0 ? <span style={styles.tabCount}>{count}</span> : null;
}

function newFutureBuyer() {
  return {
    id: `fb_${newId()}`,
    name: "",
    phone: "",
    email: "",
    referredBy: "",
    preApproved: false,
    preApprovalAmount: "",
    downPaymentReady: "",
    financingType: "",
    lender: { name: "", company: "", phone: "", email: "" },
    lookingFor: "",
    notes: "",
    checkInCadenceDays: 0,
    lastCheckIn: "",
    nextCheckIn: "",
    checkInHistory: [],
    createdAt: new Date().toISOString(),
  };
}

function FutureBuyers({ onConvertToBuyer, cloudItems, onCloudSave, onCloudRemove, isCloud }) {
  const [localItems, setLocalItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const items = isCloud ? cloudItems : localItems;
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(FUTURE_BUYERS_KEY); if (v) setLocalItems(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);
  useEffect(() => {
    if (isCloud || !loaded) return;
    try { localStorage.setItem(FUTURE_BUYERS_KEY, JSON.stringify(localItems)); } catch (e) {}
  }, [localItems, isCloud, loaded]);

  const saveItem = async (item) => {
    if (isCloud) {
      await onCloudSave(item);
    } else {
      const exists = localItems.find(i => i.id === item.id);
      setLocalItems(exists ? localItems.map(i => i.id === item.id ? item : i) : [...localItems, item]);
    }
    setEditing(null);
  };
  const removeItem = async (id) => {
    if (!confirm("Remove this future buyer?")) return;
    if (isCloud) {
      await onCloudRemove(id);
    } else {
      setLocalItems(localItems.filter(i => i.id !== id));
    }
    setEditing(null);
  };
  const convertToBuyer = async (item) => {
    if (!confirm("Convert this to an Active Transaction? The card will be removed from Future Buyers and moved to Active Transactions.")) return;

    // Remove the future buyer entry — the info is being transferred, not copied
    try {
      if (isCloud) {
        await onCloudRemove(item.id);
      } else {
        setLocalItems(prev => {
          const next = prev.filter(i => i.id !== item.id);
          try { localStorage.setItem(FUTURE_BUYERS_KEY, JSON.stringify(next)); } catch (e) {}
          return next;
        });
      }
    } catch (e) {
      console.error("Couldn't remove future buyer:", e);
    }
    setEditing(null);

    const buyerContactsList = (item.phone || item.email)
      ? [{
          id: newId(), role: "Primary",
          name: item.name || "",
          email: item.email || "",
          phone: item.phone || "",
        }]
      : [];
    onConvertToBuyer({
      buyerName: item.name,
      buyerContactsList,
      financing: item.financingType,
      downPayment: item.downPaymentReady,
      contacts: {
        listingBroker: { name: "", company: "", phone: "", email: "" },
        sellingBroker: { name: "", company: "", phone: "", email: "" },
        escrow:        { name: "", company: "", phone: "", email: "" },
        lender:        { ...item.lender },
      },
      notes: item.notes ? `From Future Buyers: ${item.notes}` : "",
    });
  };

  const filtered = search.trim()
    ? items.filter(i => {
        const q = search.toLowerCase();
        return (i.name || "").toLowerCase().includes(q) ||
               (i.email || "").toLowerCase().includes(q) ||
               (i.lookingFor || "").toLowerCase().includes(q);
      })
    : items;

  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 24, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={styles.eyebrow}>Lead Pipeline</div>
          <h1 style={{ ...styles.title, fontSize: 32 }}>Future Buyers</h1>
          <div style={{ fontSize: 13, color: "var(--ink-soft)", marginTop: 4 }}>
            Prospective buyers — track criteria, financing, and lender info while they're shopping.
          </div>
        </div>
        <button onClick={() => setEditing(newFutureBuyer())} style={{ ...styles.btn, ...styles.btnPrimary }}>
          <Plus size={14} /> Add Future Buyer
        </button>
      </div>

      {items.length > 0 && (
        <div style={styles.searchBar}>
          <Search size={16} style={{ color: "var(--ink-soft)" }} />
          <input type="text" placeholder="Search by name, email, or what they're looking for…"
            value={search} onChange={(e) => setSearch(e.target.value)} style={styles.searchInput} />
        </div>
      )}

      {items.length === 0 ? (
        <div style={styles.welcomeCard}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
            No future buyers yet.
          </div>
          <p style={{ color: "var(--ink-soft)", marginBottom: 20, maxWidth: 420, lineHeight: 1.6 }}>
            Track buyers from first contact through pre-approval — open houses, referrals, online leads, anyone you're working with.
          </p>
          <button onClick={() => setEditing(newFutureBuyer())} style={{ ...styles.btn, ...styles.btnPrimary }}>
            <Plus size={14} /> Add Future Buyer
          </button>
        </div>
      ) : (
        <div style={styles.cardGrid}>
          {filtered.map(item => (
            <button key={item.id} onClick={() => setEditing(item)} style={styles.card} data-card="true">
              <div style={styles.cardHeader}>
                <div style={{ ...styles.typePill, background: "transparent", color: "var(--ink-soft)", border: "1px dashed var(--ink-line)" }}>
                  FUTURE BUYER
                </div>
                {item.preApproved && (
                  <div style={{ fontSize: 10, fontWeight: 600, padding: "3px 8px", borderRadius: 4, background: "rgba(123, 154, 90, 0.15)", color: "#5a7a3a", letterSpacing: "0.05em" }}>
                    PRE-APPROVED
                  </div>
                )}
                <CheckInPill lead={item} compact />
              </div>
              <div style={styles.cardAddress}>
                {item.name || <span style={{ color: "var(--ink-soft)" }}>No name</span>}
              </div>
              {item.preApprovalAmount && (
                <div style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 10 }}>
                  Pre-approved for <strong style={{ color: "var(--ink)", fontVariantNumeric: "tabular-nums" }}>{fmtMoney(item.preApprovalAmount)}</strong>
                </div>
              )}
              {item.financingType && (
                <div style={styles.cardRow}>
                  <span style={{ color: "var(--ink-soft)" }}>Financing</span>
                  <span style={{ fontWeight: 500 }}>{item.financingType}</span>
                </div>
              )}
              {item.downPaymentReady && (
                <div style={styles.cardRow}>
                  <span style={{ color: "var(--ink-soft)" }}>Down Ready</span>
                  <span style={{ fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>{fmtMoney(item.downPaymentReady)}</span>
                </div>
              )}
              {item.lender?.name && (
                <div style={styles.cardRow}>
                  <span style={{ color: "var(--ink-soft)" }}>Lender</span>
                  <span style={{ fontWeight: 500 }}>{item.lender.name}</span>
                </div>
              )}
              {item.lookingFor && (
                <div style={{ marginTop: 10, fontSize: 12, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
                  <strong style={{ color: "var(--ink)" }}>Wants:</strong> {item.lookingFor}
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {editing && (
        <FutureBuyerModal
          item={editing}
          onClose={() => setEditing(null)}
          onSave={saveItem}
          onRemove={() => removeItem(editing.id)}
          onConvert={() => convertToBuyer(editing)}
          isNew={!items.find(i => i.id === editing.id)}
        />
      )}
    </>
  );
}

function FutureBuyerModal({ item, onClose, onSave, onRemove, onConvert, isNew }) {
  const [form, setForm] = useState(item);
  const update = (field, value) => setForm({ ...form, [field]: value });
  const updateLender = (field, value) => setForm({ ...form, lender: { ...form.lender, [field]: value } });
  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Future Buyer</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--ink)" }}>
              {isNew ? "New Future Buyer" : "Edit Future Buyer"}
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          <FormSection title="Contact" icon={UserCircle2}>
            <Field label="Name" full>
              <input type="text" value={form.name} onChange={(e) => update("name", e.target.value)} style={styles.input} placeholder="e.g. Jaci and Jared Watson" />
            </Field>
            <Field label="Phone"><input type="tel" value={form.phone} onChange={(e) => update("phone", e.target.value)} style={styles.input} /></Field>
            <Field label="Email"><input type="email" value={form.email} onChange={(e) => update("email", e.target.value)} style={styles.input} /></Field>
            <Field label="Referred By" full>
              <input type="text" value={form.referredBy} onChange={(e) => update("referredBy", e.target.value)} style={styles.input} placeholder="Past client, open house, online lead, referral source…" />
            </Field>
          </FormSection>

          <FormSection title="Financing" icon={Landmark}>
            <Field label="Status" full>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", padding: "8px 12px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
                <input type="checkbox" checked={form.preApproved} onChange={(e) => update("preApproved", e.target.checked)} />
                <span style={{ fontSize: 13, fontWeight: 500 }}>Pre-approved</span>
              </label>
            </Field>
            <Field label="Pre-Approval Amount">
              <input type="number" value={form.preApprovalAmount} onChange={(e) => update("preApprovalAmount", e.target.value)} style={styles.input} placeholder="500000" />
            </Field>
            <Field label="Down Payment Ready">
              <input type="number" value={form.downPaymentReady} onChange={(e) => update("downPaymentReady", e.target.value)} style={styles.input} placeholder="50000" />
            </Field>
            <Field label="Financing Type" full>
              <select value={form.financingType} onChange={(e) => update("financingType", e.target.value)} style={styles.input}>
                <option value="">—</option>
                {FINANCING_TYPES.map(f => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
          </FormSection>

          <FormSection title="Lender" icon={Landmark}>
            <Field label="Lender Name">
              <input type="text" value={form.lender.name} onChange={(e) => updateLender("name", e.target.value)} style={styles.input} />
            </Field>
            <Field label="Company">
              <input type="text" value={form.lender.company} onChange={(e) => updateLender("company", e.target.value)} style={styles.input} placeholder="e.g. Fibre Federal" />
            </Field>
            <Field label="Phone">
              <input type="tel" value={form.lender.phone} onChange={(e) => updateLender("phone", e.target.value)} style={styles.input} />
            </Field>
            <Field label="Email">
              <input type="email" value={form.lender.email} onChange={(e) => updateLender("email", e.target.value)} style={styles.input} />
            </Field>
          </FormSection>

          <FormSection title="What They're Looking For" icon={Search}>
            <Field full>
              <textarea value={form.lookingFor} onChange={(e) => update("lookingFor", e.target.value)}
                style={{ ...styles.input, minHeight: 90, resize: "vertical", fontFamily: "var(--font-body)" }}
                placeholder="e.g. 3+ bed, 2 bath, under $500k, Kalama or Longview, fenced yard, no HOA, ready to move in 30 days…" />
            </Field>
          </FormSection>

          <FormSection title="Notes" icon={FileText}>
            <Field full>
              <textarea value={form.notes} onChange={(e) => update("notes", e.target.value)}
                style={{ ...styles.input, minHeight: 90, resize: "vertical", fontFamily: "var(--font-body)" }}
                placeholder="Conversation history, showing notes, hesitations, follow-up needs…" />
            </Field>
          </FormSection>

          <FormSection title="Check-In Reminders" icon={Bell}>
            <Field full>
              <CheckInPanel lead={form} onChange={setForm} />
            </Field>
          </FormSection>
        </div>
        <div style={styles.modalFooter}>
          {!isNew && (
            <button onClick={onRemove} style={{ ...styles.btn, ...styles.btnDanger }}>
              <Trash2 size={14} /> Remove
            </button>
          )}
          <div style={{ flex: 1 }} />
          {!isNew && (
            <button onClick={onConvert} style={{ ...styles.btn, ...styles.btnGhost }}>
              <ChevronRight size={14} /> Convert to Buyer Transaction
            </button>
          )}
          <button onClick={() => onSave(form)} style={{ ...styles.btn, ...styles.btnPrimary }}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}


// ════════════════════════════════════════════════════════════════════════════
// QUICK ADD FLOATING ACTION BUTTON
// ════════════════════════════════════════════════════════════════════════════
function QuickAddFAB({ open, setOpen, onNewListing, onNewBuyer, onFutureListing, onFutureBuyer, onVendor, onSearch }) {
  return (
    <>
      {open && (
        <div onClick={() => setOpen(false)} style={styles.fabBackdrop}>
          <div onClick={(e) => e.stopPropagation()} style={styles.fabMenu}>
            <button onClick={onNewListing} style={styles.fabMenuItem}>
              <Briefcase size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>New Listing Transaction</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Active deal you're listing</div>
              </div>
            </button>
            <button onClick={onNewBuyer} style={styles.fabMenuItem}>
              <Users size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>New Selling Transaction</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Active deal with your buyer</div>
              </div>
            </button>
            <div style={styles.fabDivider} />
            <button onClick={onFutureListing} style={styles.fabMenuItem}>
              <Home size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Future Listing</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Lead — not yet signed</div>
              </div>
            </button>
            <button onClick={onFutureBuyer} style={styles.fabMenuItem}>
              <UserCircle2 size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Future Buyer</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Prospect — not yet under contract</div>
              </div>
            </button>
            <button onClick={onVendor} style={styles.fabMenuItem}>
              <Package size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Vendor</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Inspector, contractor, lender, etc.</div>
              </div>
            </button>
            <div style={styles.fabDivider} />
            <button onClick={onSearch} style={styles.fabMenuItem}>
              <Search size={16} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Search Everything</div>
                <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>Or press ⌘K / Ctrl+K</div>
              </div>
            </button>
          </div>
        </div>
      )}
      <button onClick={() => setOpen(!open)} style={{ ...styles.fab, ...(open ? styles.fabOpen : {}) }} title="Quick add (or ⌘K to search)">
        {open ? <X size={20} /> : <Plus size={20} />}
      </button>
    </>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// GLOBAL SEARCH — searches transactions, future listings, future buyers, vendors, contacts
// ════════════════════════════════════════════════════════════════════════════
function GlobalSearch({ transactions, onClose, onOpenTxn, onGoToView }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  // Load other data sources
  const [futureListings, setFutureListings] = useState([]);
  const [futureBuyers, setFutureBuyers] = useState([]);
  const [vendors, setVendors] = useState([]);
  useEffect(() => {
    try { const v = localStorage.getItem(FUTURE_LISTINGS_KEY); if (v) setFutureListings(JSON.parse(v)); } catch (e) {}
    try { const v = localStorage.getItem(FUTURE_BUYERS_KEY); if (v) setFutureBuyers(JSON.parse(v)); } catch (e) {}
    try { const v = localStorage.getItem(VENDORS_KEY); if (v) setVendors(JSON.parse(v)); } catch (e) {}
  }, []);

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return null;
    const out = { transactions: [], futureListings: [], futureBuyers: [], vendors: [], contacts: [] };
    // Transactions
    transactions.forEach(t => {
      const hay = `${t.address} ${t.city} ${t.sellerName} ${t.buyerName} ${t.notes} ${t.includedItems}`.toLowerCase();
      if (hay.includes(q)) out.transactions.push(t);
    });
    // Future listings
    futureListings.forEach(f => {
      const hay = `${f.address} ${f.city} ${f.ownerName} ${f.ownerPhone} ${f.ownerEmail} ${f.notes} ${f.referredBy}`.toLowerCase();
      if (hay.includes(q)) out.futureListings.push(f);
    });
    // Future buyers
    futureBuyers.forEach(f => {
      const hay = `${f.name} ${f.phone} ${f.email} ${f.lookingFor} ${f.notes} ${f.referredBy} ${f.lender?.name || ""} ${f.lender?.company || ""}`.toLowerCase();
      if (hay.includes(q)) out.futureBuyers.push(f);
    });
    // Vendors
    vendors.forEach(v => {
      const hay = `${v.name} ${v.company} ${v.category} ${v.phone} ${v.email} ${v.notes}`.toLowerCase();
      if (hay.includes(q)) out.vendors.push(v);
    });
    // Contacts inside transactions
    transactions.forEach(t => {
      CONTACT_ROLES.forEach(role => {
        const c = t.contacts?.[role.key];
        if (!c || !c.name) return;
        const hay = `${c.name} ${c.company} ${c.phone} ${c.email}`.toLowerCase();
        if (hay.includes(q)) out.contacts.push({ ...c, role: role.label, txn: t });
      });
    });
    return out;
  }, [q, transactions, futureListings, futureBuyers, vendors]);

  const totalCount = results
    ? results.transactions.length + results.futureListings.length + results.futureBuyers.length + results.vendors.length + results.contacts.length
    : 0;

  return (
    <div style={{ ...styles.modalBackdrop, alignItems: "flex-start", paddingTop: 80 }} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 720, maxHeight: "calc(100vh - 160px)" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ padding: "20px 24px", borderBottom: "1px solid var(--ink-line)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Search size={20} style={{ color: "var(--ink-soft)" }} />
            <input ref={inputRef} type="text" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search transactions, contacts, vendors, notes…"
              style={{ flex: 1, border: "none", background: "transparent", fontSize: 18, color: "var(--ink)", outline: "none", fontFamily: "var(--font-body)" }} />
            <kbd style={styles.kbd}>ESC</kbd>
          </div>
        </div>
        <div style={{ overflowY: "auto", flex: 1, padding: "8px 0" }}>
          {!q && (
            <div style={{ padding: 40, textAlign: "center", color: "var(--ink-soft)", fontSize: 13 }}>
              Type to search across all transactions, future leads, vendors, and contacts.
            </div>
          )}
          {q && totalCount === 0 && (
            <div style={{ padding: 40, textAlign: "center", color: "var(--ink-soft)", fontSize: 14 }}>
              No matches for "{query}"
            </div>
          )}
          {results && results.transactions.length > 0 && (
            <SearchGroup label={`Transactions (${results.transactions.length})`}>
              {results.transactions.map(t => (
                <button key={t.id} onClick={() => onOpenTxn(t)} style={styles.searchResult}>
                  <div style={{ ...styles.typePill, background: t.type === "listing" ? "var(--ink)" : "transparent", color: t.type === "listing" ? "var(--paper)" : "var(--ink)", border: t.type === "buyer" ? "1px solid var(--ink)" : "none", flexShrink: 0 }}>
                    {t.type === "listing" ? "LISTING" : "BUYER"}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.address || "(no address)"}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                      {[t.sellerName, t.buyerName].filter(Boolean).join(" → ") || "—"}
                    </div>
                  </div>
                </button>
              ))}
            </SearchGroup>
          )}
          {results && results.contacts.length > 0 && (
            <SearchGroup label={`Contacts in transactions (${results.contacts.length})`}>
              {results.contacts.map((c, i) => (
                <button key={i} onClick={() => onOpenTxn(c.txn)} style={styles.searchResult}>
                  <div style={{ fontSize: 16 }}>👤</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{c.name} <span style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 400 }}>· {c.role}</span></div>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                      {[c.company, c.phone, c.email].filter(Boolean).join(" · ")} · {c.txn.address?.split(",")[0] || "—"}
                    </div>
                  </div>
                </button>
              ))}
            </SearchGroup>
          )}
          {results && results.futureListings.length > 0 && (
            <SearchGroup label={`Future Listings (${results.futureListings.length})`}>
              {results.futureListings.map(f => (
                <button key={f.id} onClick={() => onGoToView("futureListings")} style={styles.searchResult}>
                  <Home size={16} style={{ color: "var(--ink-soft)" }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{f.address || f.ownerName || "(no address)"}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{f.ownerName || "—"}</div>
                  </div>
                </button>
              ))}
            </SearchGroup>
          )}
          {results && results.futureBuyers.length > 0 && (
            <SearchGroup label={`Future Buyers (${results.futureBuyers.length})`}>
              {results.futureBuyers.map(f => (
                <button key={f.id} onClick={() => onGoToView("futureBuyers")} style={styles.searchResult}>
                  <UserCircle2 size={16} style={{ color: "var(--ink-soft)" }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{f.name || "(no name)"}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{f.lookingFor || "—"}</div>
                  </div>
                </button>
              ))}
            </SearchGroup>
          )}
          {results && results.vendors.length > 0 && (
            <SearchGroup label={`Vendors (${results.vendors.length})`}>
              {results.vendors.map(v => (
                <button key={v.id} onClick={() => onGoToView("vendors")} style={styles.searchResult}>
                  <Package size={16} style={{ color: "var(--ink-soft)" }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{v.name} <span style={{ fontSize: 11, color: "var(--ink-soft)", fontWeight: 400 }}>· {v.category}</span></div>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{[v.company, v.phone].filter(Boolean).join(" · ")}</div>
                  </div>
                </button>
              ))}
            </SearchGroup>
          )}
        </div>
      </div>
    </div>
  );
}
function SearchGroup({ label, children }) {
  return (
    <div>
      <div style={{ padding: "10px 24px 4px", fontSize: 10, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ink-soft)" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// VENDORS — standalone phone book of inspectors, contractors, lenders, etc.
// ════════════════════════════════════════════════════════════════════════════
const VENDORS_KEY = "jct_vendors";
const VENDOR_CATEGORIES = [
  "Home Inspector", "Pest Inspector", "Septic Inspector", "Well Inspector",
  "Appraiser", "Lender", "Title / Escrow", "Insurance Agent",
  "Contractor", "Roofer", "Electrician", "Plumber", "HVAC",
  "Landscaper", "Cleaner", "Stager", "Photographer", "Sign Installer",
  "Attorney", "Surveyor", "Painter", "Handyman", "Other",
];

function VendorCountBadge() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () => {
      try { const v = localStorage.getItem(VENDORS_KEY); setCount(v ? JSON.parse(v).length : 0); }
      catch (e) { setCount(0); }
    };
    update();
    const interval = setInterval(update, 2000);
    return () => clearInterval(interval);
  }, []);
  return count > 0 ? <span style={styles.tabCount}>{count}</span> : null;
}

function newVendor() {
  return {
    id: `v_${newId()}`,
    name: "", company: "", category: "",
    phone: "", email: "", address: "",
    rating: 0, notes: "",
    createdAt: new Date().toISOString(),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// TO-DOS — dedicated tab with multiple named lists + per-item reminders
// ════════════════════════════════════════════════════════════════════════════
const TODO_LISTS_KEY = "jct_todo_lists_v1";

const TODO_FREQUENCY_OPTIONS = [
  { value: 1, label: "Every day" },
  { value: 3, label: "Every 3 days" },
  { value: 7, label: "Every week" },
  { value: 14, label: "Every 2 weeks" },
  { value: 30, label: "Every month" },
];

// Calculate when the next reminder should fire for a to-do item.
// Returns ISO date string or "" if no active reminder.
function calcNextReminder(todo) {
  if (!todo.reminderType || todo.reminderType === "none") return "";
  if (todo.reminderType === "date") {
    return todo.reminderDate || "";
  }
  if (todo.reminderType === "frequency" && todo.reminderDays > 0) {
    const base = todo.lastReminded || todo.createdAt?.split("T")[0] || formatLocalDate(new Date());
    return addDays(base, todo.reminderDays);
  }
  return "";
}

// Status: { kind: 'none' | 'overdue' | 'today' | 'upcoming' | 'scheduled', label, color, days }
function todoReminderStatus(todo) {
  const next = calcNextReminder(todo);
  if (!next || todo.complete) return { kind: "none", label: "", color: "", days: null };
  const today = formatLocalDate(new Date());
  const days = daysBetween(today, next);
  if (days === null) return { kind: "none", label: "", color: "", days: null };
  if (days < 0) {
    const abs = Math.abs(days);
    return { kind: "overdue", days, label: `${abs}d overdue`, color: "var(--accent)" };
  }
  if (days === 0) return { kind: "today", days, label: "Today", color: "var(--accent)" };
  if (days <= 3) return { kind: "upcoming", days, label: `In ${days}d`, color: "#a86b1f" };
  return { kind: "scheduled", days, label: fmtDateShort(next), color: "var(--ink-soft)" };
}

// Aggregates due/overdue/upcoming reminders across all lists, for the home widget.
function collectDueReminders(lists, windowDays = 7) {
  const all = [];
  (lists || []).forEach(list => {
    (list.items || []).forEach(item => {
      const status = todoReminderStatus(item);
      if (status.kind === "overdue" || status.kind === "today" || (status.days !== null && status.days <= windowDays)) {
        all.push({ list, item, status });
      }
    });
  });
  return all.sort((a, b) => (a.status.days ?? 9999) - (b.status.days ?? 9999));
}

function TodosTab({ isCloud, cloudItems, onCloudSave, onCloudRemove }) {
  const [localLists, setLocalLists] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [newListName, setNewListName] = useState("");

  // In cloud mode, the source of truth is the cloudItems prop (kept in sync
  // by the parent via realtime subscription). In local mode, we manage our
  // own state and persist to localStorage.
  // Sort lists by their sortOrder (falls back to createdAt for legacy lists
  // without sortOrder, ensuring stable predictable ordering).
  const listsRaw = isCloud ? (cloudItems || []) : localLists;
  const lists = useMemo(() => {
    return listsRaw.slice().sort((a, b) => {
      const aOrder = a.sortOrder ?? new Date(a.createdAt || 0).getTime();
      const bOrder = b.sortOrder ?? new Date(b.createdAt || 0).getTime();
      return aOrder - bOrder;
    });
  }, [listsRaw]);

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try {
      const stored = localStorage.getItem(TODO_LISTS_KEY);
      if (stored) setLocalLists(JSON.parse(stored));
    } catch (e) {}
    setLoaded(true);
  }, [isCloud]);

  // Auto-save local mode changes
  useEffect(() => {
    if (isCloud || !loaded) return;
    try { localStorage.setItem(TODO_LISTS_KEY, JSON.stringify(localLists)); } catch (e) {}
  }, [localLists, isCloud, loaded]);

  // Universal save handler — picks the right path based on mode
  const saveList = async (updated) => {
    if (isCloud) {
      try { await onCloudSave(updated); }
      catch (e) { console.error("Cloud save failed:", e); alert("Couldn't save to cloud: " + (e.message || "")); }
    } else {
      setLocalLists(prev => {
        const exists = prev.find(l => l.id === updated.id);
        const next = exists ? prev.map(l => l.id === updated.id ? updated : l) : [...prev, updated];
        try { localStorage.setItem(TODO_LISTS_KEY, JSON.stringify(next)); } catch (e) {}
        return next;
      });
    }
  };

  const addList = async () => {
    const name = newListName.trim();
    if (!name) return;
    // New lists get the highest sortOrder so they appear at the bottom
    const maxOrder = lists.reduce((max, l) => Math.max(max, l.sortOrder ?? 0), 0);
    const newList = {
      id: newId(), name, createdAt: new Date().toISOString(),
      items: [], sortOrder: maxOrder + 1,
    };
    await saveList(newList);
    setNewListName("");
  };

  // Move a list up or down. Reassigns sortOrder values so ordering is
  // always explicit and deterministic, even for lists that had no sortOrder
  // before (older lists created before this feature existed).
  const moveList = async (id, direction) => {
    const idx = lists.findIndex(l => l.id === id);
    if (idx === -1) return;
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= lists.length) return;

    // Build the reordered array
    const newOrder = [...lists];
    [newOrder[idx], newOrder[swapIdx]] = [newOrder[swapIdx], newOrder[idx]];

    // Assign explicit sortOrder to every list based on its new position.
    // Using gaps of 1000 leaves room for future insertions without renumbering.
    // Save each list whose sortOrder actually needs to change.
    for (let i = 0; i < newOrder.length; i++) {
      const list = newOrder[i];
      const desiredOrder = (i + 1) * 1000;
      if (list.sortOrder !== desiredOrder) {
        await saveList({ ...list, sortOrder: desiredOrder });
      }
    }
  };

  // Move a to-do item from one list to another
  const moveItem = async (itemId, fromListId, toListId) => {
    if (fromListId === toListId) return;
    const fromList = lists.find(l => l.id === fromListId);
    const toList = lists.find(l => l.id === toListId);
    if (!fromList || !toList) return;
    const item = (fromList.items || []).find(i => i.id === itemId);
    if (!item) return;
    // Remove from source
    const updatedFrom = { ...fromList, items: (fromList.items || []).filter(i => i.id !== itemId) };
    // Add to destination
    const updatedTo = { ...toList, items: [...(toList.items || []), item] };
    await saveList(updatedFrom);
    await saveList(updatedTo);
  };

  const removeList = async (id) => {
    if (!confirm("Delete this list and all its to-dos?")) return;
    if (isCloud) {
      try { await onCloudRemove(id); }
      catch (e) { alert("Couldn't delete from cloud: " + (e.message || "")); }
    } else {
      setLocalLists(prev => {
        const next = prev.filter(l => l.id !== id);
        try { localStorage.setItem(TODO_LISTS_KEY, JSON.stringify(next)); } catch (e) {}
        return next;
      });
    }
  };

  const renameList = async (id) => {
    const list = lists.find(l => l.id === id);
    if (!list) return;
    const name = prompt("Rename list:", list.name);
    if (!name || name.trim() === list.name) return;
    await saveList({ ...list, name: name.trim() });
  };

  const updateList = async (id, updates) => {
    const existing = lists.find(l => l.id === id);
    if (!existing) return;
    await saveList({ ...existing, ...updates });
  };

  if (!loaded) return null;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 20 }}>
        <div>
          <h1 style={{ ...styles.pageTitle, marginBottom: 4 }}>To-Dos</h1>
          <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>
            {lists.length === 0 ? "No lists yet. Create your first one below." : `${lists.length} list${lists.length === 1 ? "" : "s"}`}
            {isCloud && <span style={{ marginLeft: 8, color: "var(--accent)" }}> · ☁ Syncs across devices</span>}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 24 }}>
        <input
          type="text"
          value={newListName}
          onChange={(e) => setNewListName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addList(); } }}
          placeholder="New list name (e.g. Follow-ups, This Week, Personal…)"
          style={{ ...styles.input, flex: 1 }}
        />
        <button onClick={addList} style={{ ...styles.btn, ...styles.btnPrimary }}>
          <Plus size={14} /> Add List
        </button>
      </div>

      {lists.map((list, idx) => (
        <TodoListBlock
          key={list.id}
          list={list}
          allLists={lists}
          isFirst={idx === 0}
          isLast={idx === lists.length - 1}
          onUpdate={(updates) => updateList(list.id, updates)}
          onRemove={() => removeList(list.id)}
          onRename={() => renameList(list.id)}
          onMoveUp={() => moveList(list.id, -1)}
          onMoveDown={() => moveList(list.id, +1)}
          onMoveItem={(itemId, toListId) => moveItem(itemId, list.id, toListId)}
        />
      ))}

      {lists.length === 0 && (
        <div style={{ padding: "60px 20px", textAlign: "center", color: "var(--ink-soft)", background: "var(--paper-soft)", border: "1px dashed var(--ink-line)", borderRadius: 12 }}>
          <CheckCircle2 size={28} style={{ opacity: 0.3, marginBottom: 10 }} /><br/>
          Create a list above to get started. Each list can hold to-dos with optional reminders.
        </div>
      )}
    </div>
  );
}

function TodoListBlock({ list, allLists, isFirst, isLast, onUpdate, onRemove, onRename, onMoveUp, onMoveDown, onMoveItem }) {
  const [newItemText, setNewItemText] = useState("");
  const [editingReminder, setEditingReminder] = useState(null); // item id or null
  const [movingItemId, setMovingItemId] = useState(null); // item id or null

  const addItem = () => {
    const text = newItemText.trim();
    if (!text) return;
    const newItem = {
      id: newId(),
      text,
      complete: false,
      reminderType: "none",
      reminderDays: 0,
      reminderDate: "",
      lastReminded: "",
      createdAt: new Date().toISOString(),
    };
    onUpdate({ items: [...(list.items || []), newItem] });
    setNewItemText("");
  };

  const updateItem = (id, updates) => {
    onUpdate({ items: list.items.map(i => i.id === id ? { ...i, ...updates } : i) });
  };

  const removeItem = (id) => {
    onUpdate({ items: list.items.filter(i => i.id !== id) });
  };

  const toggleComplete = (id) => {
    const item = list.items.find(i => i.id === id);
    updateItem(id, { complete: !item.complete });
  };

  const editItemText = (id) => {
    const item = list.items.find(i => i.id === id);
    const text = prompt("Edit to-do:", item.text);
    if (text && text.trim() !== item.text) updateItem(id, { text: text.trim() });
  };

  const activeItems = (list.items || []).filter(i => !i.complete);
  const doneItems = (list.items || []).filter(i => i.complete);
  // Other lists to move items to (excludes this list)
  const otherLists = (allLists || []).filter(l => l.id !== list.id);

  return (
    <div style={{ background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, padding: 18, marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <h2 style={{ fontFamily: "var(--font-display)", fontSize: 20, fontWeight: 600, color: "var(--ink)", margin: 0 }}>
          {list.name}
          <span style={{ color: "var(--ink-soft)", fontSize: 13, fontWeight: 400, marginLeft: 8 }}>
            {activeItems.length} active{doneItems.length > 0 ? ` · ${doneItems.length} done` : ""}
          </span>
        </h2>
        <div style={{ display: "flex", gap: 4 }}>
          <button onClick={onMoveUp} disabled={isFirst}
            style={{ background: "transparent", border: "none", color: isFirst ? "var(--ink-line)" : "var(--ink-soft)", padding: 6, cursor: isFirst ? "not-allowed" : "pointer" }}
            title="Move list up">
            ▲
          </button>
          <button onClick={onMoveDown} disabled={isLast}
            style={{ background: "transparent", border: "none", color: isLast ? "var(--ink-line)" : "var(--ink-soft)", padding: 6, cursor: isLast ? "not-allowed" : "pointer" }}
            title="Move list down">
            ▼
          </button>
          <button onClick={onRename} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 6, cursor: "pointer" }} title="Rename list">
            <Edit3 size={14} />
          </button>
          <button onClick={onRemove} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 6, cursor: "pointer" }} title="Delete list">
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 12 }}>
        {activeItems.map(item => (
          <div key={item.id}>
            <TodoItem
              item={item}
              onToggle={() => toggleComplete(item.id)}
              onEdit={() => editItemText(item.id)}
              onRemove={() => removeItem(item.id)}
              onSetReminder={(updates) => updateItem(item.id, updates)}
              reminderOpen={editingReminder === item.id}
              onToggleReminder={() => setEditingReminder(editingReminder === item.id ? null : item.id)}
              canMove={otherLists.length > 0}
              onMoveClick={() => setMovingItemId(movingItemId === item.id ? null : item.id)}
            />
            {movingItemId === item.id && otherLists.length > 0 && (
              <div style={{
                marginLeft: 40, marginTop: 4, marginBottom: 4, padding: 8,
                background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8
              }}>
                <div style={{ fontSize: 11, color: "var(--ink-soft)", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.08em" }}>
                  Move to list
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                  {otherLists.map(l => (
                    <button
                      key={l.id}
                      onClick={() => { onMoveItem(item.id, l.id); setMovingItemId(null); }}
                      style={{
                        fontSize: 12, padding: "4px 10px", borderRadius: 4,
                        border: "1px solid var(--ink-line)", background: "var(--paper)",
                        color: "var(--ink)", cursor: "pointer",
                      }}>
                      {l.name}
                    </button>
                  ))}
                  <button
                    onClick={() => setMovingItemId(null)}
                    style={{
                      fontSize: 12, padding: "4px 10px", borderRadius: 4,
                      border: "none", background: "transparent",
                      color: "var(--ink-soft)", cursor: "pointer",
                    }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        <input
          type="text"
          value={newItemText}
          onChange={(e) => setNewItemText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addItem(); } }}
          placeholder="Add a to-do…"
          style={{ ...styles.input, flex: 1, fontSize: 13 }}
        />
        <button onClick={addItem} style={{ ...styles.btn, ...styles.btnGhost, padding: "6px 10px" }}>
          <Plus size={14} />
        </button>
      </div>

      {doneItems.length > 0 && (
        <details style={{ marginTop: 14, fontSize: 12 }}>
          <summary style={{ cursor: "pointer", color: "var(--ink-soft)", padding: "6px 0" }}>
            Show completed ({doneItems.length})
          </summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
            {doneItems.map(item => (
              <TodoItem
                key={item.id}
                item={item}
                onToggle={() => toggleComplete(item.id)}
                onEdit={() => editItemText(item.id)}
                onRemove={() => removeItem(item.id)}
                onSetReminder={(updates) => updateItem(item.id, updates)}
                reminderOpen={false}
                onToggleReminder={() => {}}
              />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function TodoItem({ item, onToggle, onEdit, onRemove, onSetReminder, reminderOpen, onToggleReminder, canMove, onMoveClick }) {
  const status = todoReminderStatus(item);

  return (
    <div style={{ background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8, padding: "8px 10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <input
          type="checkbox"
          checked={item.complete}
          onChange={onToggle}
          style={{ cursor: "pointer", width: 16, height: 16, flexShrink: 0 }}
        />
        <span
          onClick={onEdit}
          style={{ flex: 1, fontSize: 14, color: "var(--ink)", cursor: "pointer", opacity: item.complete ? 0.55 : 1 }}
          title="Click to edit"
        >
          {item.text}
        </span>
        {status.kind !== "none" && (
          <span style={{ fontSize: 11, fontWeight: 600, color: status.color, padding: "2px 7px", borderRadius: 4, background: status.kind === "overdue" || status.kind === "today" ? "rgba(196, 96, 47, 0.1)" : "var(--paper-soft)", whiteSpace: "nowrap" }}>
            🔔 {status.label}
          </span>
        )}
        <button onClick={onToggleReminder} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }} title="Set reminder">
          <Bell size={13} />
        </button>
        {canMove && (
          <button onClick={onMoveClick} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer", fontSize: 13 }} title="Move to another list">
            ↔
          </button>
        )}
        <button onClick={onRemove} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }} title="Delete">
          <X size={13} />
        </button>
      </div>

      {reminderOpen && (
        <div style={{ marginTop: 10, padding: 10, background: "var(--paper-soft)", borderRadius: 6, fontSize: 12 }}>
          <div style={{ marginBottom: 8, fontWeight: 600, color: "var(--ink-soft)", textTransform: "uppercase", letterSpacing: "0.08em", fontSize: 10 }}>Reminder</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
            <button
              onClick={() => onSetReminder({ reminderType: "none", reminderDays: 0, reminderDate: "" })}
              style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid var(--ink-line)", background: item.reminderType === "none" ? "var(--ink)" : "var(--paper)", color: item.reminderType === "none" ? "var(--paper)" : "var(--ink)", cursor: "pointer", fontSize: 12 }}
            >
              None
            </button>
            <button
              onClick={() => onSetReminder({ reminderType: "date", reminderDays: 0 })}
              style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid var(--ink-line)", background: item.reminderType === "date" ? "var(--ink)" : "var(--paper)", color: item.reminderType === "date" ? "var(--paper)" : "var(--ink)", cursor: "pointer", fontSize: 12 }}
            >
              Specific date
            </button>
            <button
              onClick={() => onSetReminder({ reminderType: "frequency", reminderDate: "" })}
              style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid var(--ink-line)", background: item.reminderType === "frequency" ? "var(--ink)" : "var(--paper)", color: item.reminderType === "frequency" ? "var(--paper)" : "var(--ink)", cursor: "pointer", fontSize: 12 }}
            >
              Recurring
            </button>
          </div>

          {item.reminderType === "date" && (
            <input
              type="date"
              value={item.reminderDate || ""}
              onChange={(e) => onSetReminder({ reminderDate: e.target.value })}
              style={{ ...styles.input, fontSize: 13, padding: "6px 8px" }}
            />
          )}

          {item.reminderType === "frequency" && (
            <select
              value={item.reminderDays || 7}
              onChange={(e) => onSetReminder({ reminderDays: parseInt(e.target.value, 10) })}
              style={{ ...styles.input, fontSize: 13, padding: "6px 8px" }}
            >
              {TODO_FREQUENCY_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Home widget: To-Do Reminders ────────────────────────────────────────────
function TodoRemindersWidget({ onGoToView, isCloud, cloudItems, onCloudSave }) {
  const [localLists, setLocalLists] = useState([]);

  // In cloud mode, use the cloudItems prop (kept fresh by realtime sub).
  // In local mode, poll localStorage so changes from the To-Dos tab show up.
  const lists = isCloud ? (cloudItems || []) : localLists;

  useEffect(() => {
    if (isCloud) return;
    const reload = () => {
      try {
        const stored = localStorage.getItem(TODO_LISTS_KEY);
        setLocalLists(stored ? JSON.parse(stored) : []);
      } catch (e) { setLocalLists([]); }
    };
    reload();
    const id = setInterval(reload, 3000);
    return () => clearInterval(id);
  }, [isCloud]);

  const due = collectDueReminders(lists, 7);

  // Acknowledge a recurring reminder — bumps lastReminded so nextReminder rolls forward
  const acknowledge = async (listId, itemId) => {
    const today = formatLocalDate(new Date());
    const targetList = lists.find(l => l.id === listId);
    if (!targetList) return;
    const updatedItems = targetList.items.map(i => i.id !== itemId ? i : (
      i.reminderType === "frequency" ? { ...i, lastReminded: today } : { ...i, reminderType: "none" }
    ));
    const updatedList = { ...targetList, items: updatedItems };

    if (isCloud) {
      try { await onCloudSave(updatedList); }
      catch (e) { console.error("Cloud save failed:", e); alert("Couldn't update reminder: " + (e.message || "")); }
    } else {
      const next = lists.map(l => l.id === listId ? updatedList : l);
      setLocalLists(next);
      try { localStorage.setItem(TODO_LISTS_KEY, JSON.stringify(next)); } catch (e) {}
    }
  };

  return (
    <div>
      <div style={styles.sectionTitleRow}>
        <h2 style={styles.sectionTitle}>To-Do Reminders</h2>
        {due.length > 0 && <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>{due.length} due</div>}
      </div>
      <div style={{ background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, overflow: "hidden" }}>
        {due.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "var(--ink-soft)", fontSize: 13 }}>
            <CheckCircle2 size={18} style={{ opacity: 0.4, marginBottom: 6 }} /><br/>
            No reminders due. Set reminders in the To-Dos tab.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {due.map(({ list, item, status }) => (
              <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: "1px solid var(--ink-line)" }}>
                <div style={{
                  width: 8, height: 8, borderRadius: "50%",
                  background: status.kind === "overdue" || status.kind === "today" ? "var(--accent)" : status.kind === "upcoming" ? "#a86b1f" : "var(--ink-soft)",
                  flexShrink: 0,
                }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.text}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>
                    {list.name} · {status.label}
                  </div>
                </div>
                <button
                  onClick={() => acknowledge(list.id, item.id)}
                  style={{ ...styles.btn, ...styles.btnGhost, padding: "3px 9px", fontSize: 11 }}
                  title={item.reminderType === "frequency" ? "Mark done for now — reminder will roll forward" : "Dismiss reminder"}
                >
                  Done
                </button>
              </div>
            ))}
            <button
              onClick={() => onGoToView && onGoToView("todos")}
              style={{ padding: "8px 14px", border: "none", background: "transparent", color: "var(--ink-soft)", fontSize: 12, cursor: "pointer", textAlign: "center" }}
            >
              Open To-Dos tab →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Formats a vendor's contact info for copy-paste into email/text.
function formatVendorContact(v) {
  const lines = [];
  if (v.name) lines.push(v.name);
  if (v.company) lines.push(v.company);
  if (v.phone) lines.push(v.phone);
  if (v.email) lines.push(v.email);
  return lines.join("\n");
}

// Formats multiple vendors as one combined block.
function formatVendorContactList(vendors) {
  return vendors.map(formatVendorContact).join("\n\n———\n\n");
}

// Modal that pops up showing vendor contact info ready to copy.
// Shows a big textarea pre-selected, plus a Copy button.
function VendorSendModal({ vendors, onClose }) {
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef(null);
  const text = formatVendorContactList(vendors);

  // Auto-select the textarea content when the modal opens so user can
  // just hit Cmd/Ctrl+C immediately.
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.select();
    }
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch (e) {
      // Fallback: tell the user to copy manually from the textarea
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.select();
      }
      alert("Clipboard access blocked — please press Cmd+C (or Ctrl+C) to copy the highlighted text.");
    }
  };

  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Vendor Contacts</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>
              {vendors.length === 1 ? "Send Contact" : `Send ${vendors.length} Contacts`}
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          <div style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 10 }}>
            The contact info is ready below. Tap "Copy to Clipboard" or select the text and copy manually, then paste into your email or text.
          </div>
          <textarea
            ref={textareaRef}
            readOnly
            value={text}
            style={{
              ...styles.input,
              minHeight: 220,
              fontFamily: "var(--font-body)",
              fontSize: 13,
              lineHeight: 1.5,
              resize: "vertical",
            }}
            onClick={(e) => e.target.select()}
          />
        </div>
        <div style={styles.modalFooter}>
          <div style={{ flex: 1 }} />
          <button onClick={onClose} style={{ ...styles.btn, ...styles.btnGhost }}>Close</button>
          <button
            onClick={handleCopy}
            style={{
              ...styles.btn,
              ...styles.btnPrimary,
              background: copied ? "var(--accent)" : undefined,
            }}
          >
            {copied ? <><CheckCircle2 size={14} /> Copied!</> : <><Send size={14} /> Copy to Clipboard</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// Inline "Send" button on each vendor card. Click → opens the popup with this vendor.
function SendVendorButton({ vendor }) {
  const [showModal, setShowModal] = useState(false);

  const handleClick = (e) => {
    e.stopPropagation();
    e.preventDefault();
    setShowModal(true);
  };

  return (
    <>
      <span
        role="button"
        tabIndex={0}
        onClick={handleClick}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") handleClick(e); }}
        style={{
          display: "inline-flex", alignItems: "center", gap: 4,
          padding: "4px 10px", fontSize: 11, fontWeight: 500,
          borderRadius: 6, border: "1px solid var(--ink-line)",
          background: "var(--paper)",
          color: "var(--ink)",
          cursor: "pointer", userSelect: "none",
        }}
        title="Show contact info to copy/send"
      >
        <Send size={11} /> Send
      </span>
      {showModal && <VendorSendModal vendors={[vendor]} onClose={() => setShowModal(false)} />}
    </>
  );
}

function Vendors({ cloudItems, onCloudSave, onCloudRemove, isCloud }) {
  const [localItems, setLocalItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const items = isCloud ? cloudItems : localItems;
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const [filterCat, setFilterCat] = useState("");
  const [selectedIds, setSelectedIds] = useState(new Set());

  useEffect(() => {
    if (isCloud) { setLoaded(true); return; }
    try { const v = localStorage.getItem(VENDORS_KEY); if (v) setLocalItems(JSON.parse(v)); } catch (e) {}
    setLoaded(true);
  }, [isCloud]);
  useEffect(() => {
    if (isCloud || !loaded) return;
    try { localStorage.setItem(VENDORS_KEY, JSON.stringify(localItems)); } catch (e) {}
  }, [localItems, isCloud, loaded]);

  const saveItem = async (v) => {
    if (isCloud) {
      await onCloudSave(v);
    } else {
      // Functional update to avoid stale closures
      setLocalItems(prev => {
        const exists = prev.find(i => i.id === v.id);
        const next = exists ? prev.map(i => i.id === v.id ? v : i) : [...prev, v];
        // Save immediately for reliability
        try { localStorage.setItem(VENDORS_KEY, JSON.stringify(next)); } catch (e) {}
        return next;
      });
    }
    setEditing(null);
  };
  const removeItem = async (id) => {
    if (!confirm("Remove this vendor?")) return;
    if (isCloud) {
      await onCloudRemove(id);
    } else {
      // Functional update + immediate save — avoids any stale state issues
      setLocalItems(prev => {
        const next = prev.filter(i => i.id !== id);
        try { localStorage.setItem(VENDORS_KEY, JSON.stringify(next)); } catch (e) {}
        return next;
      });
    }
    // Also remove from selection if it was selected
    setSelectedIds(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setEditing(null);
  };

  // ─── Multi-select helpers ──────────────────────────────────────────────
  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const clearSelection = () => setSelectedIds(new Set());
  const selectedVendors = items.filter(v => selectedIds.has(v.id));

  // Open the contact popup with multiple selected vendors.
  const [showBulkSendModal, setShowBulkSendModal] = useState(false);
  const sendSelected = () => {
    if (selectedVendors.length === 0) return;
    setShowBulkSendModal(true);
  };

  const filtered = items.filter(v => {
    if (filterCat && v.category !== filterCat) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (v.name + " " + v.company + " " + v.category + " " + v.phone + " " + v.email + " " + v.notes).toLowerCase().includes(q);
  });

  // Group by category
  const grouped = useMemo(() => {
    const g = {};
    filtered.forEach(v => {
      const cat = v.category || "Uncategorized";
      if (!g[cat]) g[cat] = [];
      g[cat].push(v);
    });
    return Object.entries(g).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 24, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={styles.eyebrow}>Phone Book</div>
          <h1 style={{ ...styles.title, fontSize: 32 }}>Vendors</h1>
          <div style={{ fontSize: 13, color: "var(--ink-soft)", marginTop: 4 }}>
            Inspectors, lenders, contractors — your trusted referrals in one place.
          </div>
        </div>
        <button onClick={() => setEditing(newVendor())} style={{ ...styles.btn, ...styles.btnPrimary }}>
          <Plus size={14} /> Add Vendor
        </button>
      </div>

      {items.length > 0 && (
        <div style={{ display: "flex", gap: 10, marginBottom: 24, flexWrap: "wrap" }}>
          <div style={{ ...styles.searchBar, flex: 1, minWidth: 240, marginBottom: 0 }}>
            <Search size={16} style={{ color: "var(--ink-soft)" }} />
            <input type="text" placeholder="Search vendors…" value={search}
              onChange={(e) => setSearch(e.target.value)} style={styles.searchInput} />
          </div>
          <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)}
            style={{ ...styles.input, width: "auto", minWidth: 160 }}>
            <option value="">All categories</option>
            {VENDOR_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      )}

      {items.length === 0 ? (
        <div style={styles.welcomeCard}>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 28, color: "var(--ink)", marginBottom: 8 }}>
            No vendors yet.
          </div>
          <p style={{ color: "var(--ink-soft)", marginBottom: 20, maxWidth: 420, lineHeight: 1.6 }}>
            Build your phone book of trusted inspectors, contractors, lenders, and other vendors you refer regularly.
          </p>
          <button onClick={() => setEditing(newVendor())} style={{ ...styles.btn, ...styles.btnPrimary }}>
            <Plus size={14} /> Add Vendor
          </button>
        </div>
      ) : (
        <div>
          {grouped.map(([cat, list]) => (
            <div key={cat} style={{ marginBottom: 28 }}>
              <h2 style={{ ...styles.sectionTitle, fontSize: 16, color: "var(--ink-soft)" }}>{cat}</h2>
              <div style={styles.cardGrid}>
                {list.map(v => {
                  const isSelected = selectedIds.has(v.id);
                  return (
                  <div key={v.id} style={{ position: "relative" }}>
                    <button onClick={() => setEditing(v)} style={{ ...styles.card, paddingTop: 32, ...(isSelected ? { borderColor: "var(--accent)", boxShadow: "0 0 0 1px var(--accent)" } : {}) }} data-card="true">
                      <div style={styles.cardAddress}>{v.name || "(no name)"}</div>
                      {v.company && <div style={styles.cardCity}>{v.company}</div>}
                      {v.phone && (
                        <a href={`tel:${v.phone}`} onClick={(e) => e.stopPropagation()}
                          style={{ display: "block", marginTop: 8, fontSize: 13, color: "var(--ink)", textDecoration: "none" }}>
                          📞 {v.phone}
                        </a>
                      )}
                      {v.email && (
                        <a href={`mailto:${v.email}`} onClick={(e) => e.stopPropagation()}
                          style={{ display: "block", marginTop: 4, fontSize: 13, color: "var(--ink)", textDecoration: "none" }}>
                          ✉ {v.email}
                        </a>
                      )}
                      {v.rating > 0 && (
                        <div style={{ marginTop: 8, color: "var(--accent)", fontSize: 14 }}>
                          {"★".repeat(v.rating)}{"☆".repeat(5 - v.rating)}
                        </div>
                      )}
                      {v.notes && (
                        <div style={{ marginTop: 8, fontSize: 12, color: "var(--ink-soft)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                          {v.notes}
                        </div>
                      )}
                      <div style={{ marginTop: 10, display: "flex", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                        <SendVendorButton vendor={v} />
                      </div>
                    </button>
                    {/* Selection checkbox — overlay, positioned absolutely outside the inner button */}
                    <label
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: "absolute", top: 8, left: 8, zIndex: 2,
                        display: "flex", alignItems: "center", gap: 4,
                        cursor: "pointer", padding: "2px 6px",
                        borderRadius: 4, background: "var(--paper)",
                        border: "1px solid " + (isSelected ? "var(--accent)" : "var(--ink-line)"),
                        fontSize: 11, fontWeight: 500,
                        color: isSelected ? "var(--accent)" : "var(--ink-soft)",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(v.id)}
                        onClick={(e) => e.stopPropagation()}
                        style={{ margin: 0, cursor: "pointer" }}
                      />
                      <span>Select</span>
                    </label>
                  </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <VendorModal
          item={editing}
          onClose={() => setEditing(null)}
          onSave={saveItem}
          onRemove={() => removeItem(editing.id)}
          isNew={!items.find(i => i.id === editing.id)}
        />
      )}

      {/* Floating action bar — appears when 1+ vendors selected */}
      {selectedVendors.length > 0 && (
        <div style={{
          position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)",
          background: "var(--ink)", color: "var(--paper)",
          borderRadius: 12, padding: "10px 16px",
          boxShadow: "0 8px 32px -8px rgba(26, 44, 71, 0.4)",
          display: "flex", alignItems: "center", gap: 14,
          fontSize: 13, fontWeight: 500,
          zIndex: 100,
        }}>
          <span>{selectedVendors.length} vendor{selectedVendors.length === 1 ? "" : "s"} selected</span>
          <button
            onClick={sendSelected}
            style={{
              ...styles.btn,
              background: "var(--paper)",
              color: "var(--ink)",
              padding: "6px 14px", fontSize: 13, fontWeight: 600,
            }}
          >
            <Send size={13} /> Send Selected
          </button>
          <button
            onClick={clearSelection}
            style={{
              background: "transparent", border: "1px solid rgba(255,255,255,0.3)",
              color: "var(--paper)", padding: "6px 12px", borderRadius: 6,
              cursor: "pointer", fontSize: 13,
            }}
          >
            Clear
          </button>
        </div>
      )}

      {/* Bulk send modal — opens when Send Selected clicked */}
      {showBulkSendModal && (
        <VendorSendModal
          vendors={selectedVendors}
          onClose={() => setShowBulkSendModal(false)}
        />
      )}
    </>
  );
}

function VendorModal({ item, onClose, onSave, onRemove, isNew }) {
  const [form, setForm] = useState(item);
  const update = (k, v) => setForm({ ...form, [k]: v });
  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Vendor</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>
              {isNew ? "New Vendor" : "Edit Vendor"}
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          <FormSection title="Details" icon={Package}>
            <Field label="Name"><input type="text" value={form.name} onChange={(e) => update("name", e.target.value)} style={styles.input} /></Field>
            <Field label="Company"><input type="text" value={form.company} onChange={(e) => update("company", e.target.value)} style={styles.input} /></Field>
            <Field label="Category" full>
              <select value={form.category} onChange={(e) => update("category", e.target.value)} style={styles.input}>
                <option value="">—</option>
                {VENDOR_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Phone"><input type="tel" value={form.phone} onChange={(e) => update("phone", e.target.value)} style={styles.input} /></Field>
            <Field label="Email"><input type="email" value={form.email} onChange={(e) => update("email", e.target.value)} style={styles.input} /></Field>
            <Field label="Address" full><input type="text" value={form.address} onChange={(e) => update("address", e.target.value)} style={styles.input} /></Field>
            <Field label="Rating" full>
              <div style={{ display: "flex", gap: 4 }}>
                {[1, 2, 3, 4, 5].map(n => (
                  <button key={n} type="button" onClick={() => update("rating", form.rating === n ? 0 : n)}
                    style={{ background: "transparent", border: "none", padding: 4, cursor: "pointer", color: form.rating >= n ? "var(--accent)" : "var(--ink-line)", fontSize: 24 }}>
                    ★
                  </button>
                ))}
              </div>
            </Field>
          </FormSection>
          <FormSection title="Notes" icon={FileText}>
            <Field full>
              <textarea value={form.notes} onChange={(e) => update("notes", e.target.value)}
                style={{ ...styles.input, minHeight: 80, resize: "vertical", fontFamily: "var(--font-body)" }}
                placeholder="What you'd tell a client about them — reliability, pricing, specialties, gotchas…" />
            </Field>
          </FormSection>
        </div>
        <div style={styles.modalFooter}>
          {!isNew && <button onClick={onRemove} style={{ ...styles.btn, ...styles.btnDanger }}><Trash2 size={14} /> Remove</button>}
          <div style={{ flex: 1 }} />
          <button onClick={() => onSave(form)} style={{ ...styles.btn, ...styles.btnPrimary }}>Save</button>
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// CHECKLIST TEMPLATES + DATA — pre-listing and closing
// ════════════════════════════════════════════════════════════════════════════
const PRELIST_TEMPLATES_KEY = "jct_prelist_templates";
const CLOSING_TEMPLATE_KEY = "jct_closing_template";

const DEFAULT_PRELIST_TEMPLATES = [
  {
    id: "standard",
    name: "Standard",
    items: [
      "Listing agreement signed",
      "Owner CMA presented",
      "Pre-listing inspection scheduled",
      "Photographer booked",
      "Stager consult (if needed)",
      "MLS entered",
      "Sign installed",
      "Lockbox installed",
      "Brochures printed",
      "Showing instructions set",
      "Coming soon flyer to top buyers",
      "Open house scheduled",
    ],
  },
  {
    id: "luxury",
    name: "Luxury",
    items: [
      "Listing agreement signed",
      "Detailed CMA + market analysis presented",
      "Pre-listing inspection completed",
      "Professional staging arranged",
      "Architectural photography + drone",
      "Twilight photos scheduled",
      "Video walkthrough produced",
      "Custom property website built",
      "MLS entered (all luxury networks)",
      "Sign installed (custom luxury sign)",
      "Lockbox installed",
      "High-end brochures printed",
      "Showing instructions set (appointment only)",
      "Coming soon email to luxury buyer list",
      "Private broker preview scheduled",
      "Open house plan (by invitation)",
    ],
  },
  {
    id: "fsbo",
    name: "FSBO Conversion",
    items: [
      "Listing agreement signed (transferred from FSBO)",
      "Review FSBO marketing for incorrect info",
      "New CMA presented (vs FSBO pricing)",
      "Photographer booked (replace FSBO photos)",
      "MLS entered",
      "Replace FSBO signage with brokerage sign",
      "Lockbox installed",
      "Brochures printed",
      "Reach out to any prior FSBO inquiries",
      "Showing instructions set",
      "First-week open house",
    ],
  },
];

const DEFAULT_CLOSING_TEMPLATE = {
  id: "default",
  name: "Standard Closing",
  items: [
    "Final commission disbursement received",
    "File closed in Paperless Pipeline",
    "Sign and lockbox removed",
    "Client thank-you gift sent",
    "Closing photo (if buyer is willing)",
    "Request Google / Zillow review",
    "Ask for testimonial",
    "Send to past-client database",
    "Add to anniversary follow-up list",
    "Send post-closing utilities checklist to buyer",
    "Send referral request",
    "Update business records / track commission",
  ],
};

function loadPrelistTemplates() {
  try {
    const v = localStorage.getItem(PRELIST_TEMPLATES_KEY);
    if (v) return JSON.parse(v);
  } catch (e) {}
  return DEFAULT_PRELIST_TEMPLATES;
}
function loadClosingTemplate() {
  try {
    const v = localStorage.getItem(CLOSING_TEMPLATE_KEY);
    if (v) return JSON.parse(v);
  } catch (e) {}
  return DEFAULT_CLOSING_TEMPLATE;
}

// ════════════════════════════════════════════════════════════════════════════
// CHECKLIST COMPONENT — used inside transaction detail for prelist + closing
// ════════════════════════════════════════════════════════════════════════════
function ChecklistSection({ title, icon: Icon, items, onChange, templates, onApplyTemplate, allowTemplateEdit, onEditTemplate }) {
  const [newItemText, setNewItemText] = useState("");
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);

  const toggleItem = (id) => onChange(items.map(it => it.id === id ? { ...it, done: !it.done } : it));
  const removeItem = (id) => onChange(items.filter(it => it.id !== id));
  const updateItemText = (id, text) => onChange(items.map(it => it.id === id ? { ...it, text } : it));
  const addItem = () => {
    if (!newItemText.trim()) return;
    onChange([...items, { id: newId(), text: newItemText.trim(), done: false }]);
    setNewItemText("");
  };

  const done = items.filter(i => i.done).length;

  return (
    <div style={{ marginTop: 28 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div style={styles.formSectionTitle}>
          {Icon && <Icon size={11} style={{ marginRight: 6, verticalAlign: -1 }} />}
          {title} {items.length > 0 && <span style={{ color: "var(--ink-soft)", fontWeight: 400, marginLeft: 6 }}>({done}/{items.length})</span>}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {templates && templates.length > 0 && items.length === 0 && (
            <button onClick={() => setShowTemplatePicker(!showTemplatePicker)}
              style={{ ...styles.btn, ...styles.btnGhost, padding: "4px 10px", fontSize: 11 }}>
              Apply template
            </button>
          )}
          {allowTemplateEdit && (
            <button onClick={onEditTemplate}
              style={{ ...styles.btn, ...styles.btnGhost, padding: "4px 10px", fontSize: 11 }}>
              <Edit3 size={10} /> Edit template
            </button>
          )}
        </div>
      </div>

      {showTemplatePicker && (
        <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
          {templates.map(t => (
            <button key={t.id} onClick={() => { onApplyTemplate(t); setShowTemplatePicker(false); }}
              style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}>
              {t.name} ({t.items.length} items)
            </button>
          ))}
          <button onClick={() => setShowTemplatePicker(false)} style={{ ...styles.btn, padding: "6px 10px", fontSize: 11, background: "transparent", color: "var(--ink-soft)", border: "none" }}>Cancel</button>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {items.map(it => (
          <div key={it.id} style={styles.milestoneRow}>
            <button onClick={() => toggleItem(it.id)} style={styles.checkBtn}>
              {it.done
                ? <CheckCircle2 size={16} style={{ color: "var(--accent)" }} />
                : <Circle size={16} style={{ color: "var(--ink-soft)" }} />}
            </button>
            <input type="text" value={it.text} onChange={(e) => updateItemText(it.id, e.target.value)}
              style={{ flex: 1, padding: "4px 6px", border: "none", background: "transparent", fontSize: 13, color: it.done ? "var(--ink-soft)" : "var(--ink)", outline: "none" }} />
            <button onClick={() => removeItem(it.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }}>
              <X size={12} />
            </button>
          </div>
        ))}
        <div style={{ ...styles.addMilestoneRow, marginTop: 4 }}>
          <input type="text" placeholder="Add an item…" value={newItemText}
            onChange={(e) => setNewItemText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addItem(); } }}
            style={{ ...styles.input, flex: 1, padding: "6px 10px", fontSize: 13 }} />
          <button onClick={addItem} disabled={!newItemText.trim()}
            style={{ ...styles.btn, ...styles.btnGhost, padding: "6px 10px", fontSize: 12, opacity: newItemText.trim() ? 1 : 0.5 }}>
            <Plus size={12} /> Add
          </button>
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// TEMPLATE EDITOR — manage prelist and closing templates
// ════════════════════════════════════════════════════════════════════════════
function TemplateEditorModal({ kind: initialKind, onClose, isCloud, updateSetting }) {
  // Allow switching between prelist and closing templates inside the same modal
  const [kind, setKind] = useState(initialKind || "prelist");
  const [templates, setTemplates] = useState(
    kind === "prelist" ? loadPrelistTemplates() : [loadClosingTemplate()]
  );
  const [activeId, setActiveId] = useState(templates[0]?.id);
  const active = templates.find(t => t.id === activeId);
  const [newItemText, setNewItemText] = useState("");

  // When switching template kind, reload the templates and pick the first
  const switchKind = (newKind) => {
    if (newKind === kind) return;
    const fresh = newKind === "prelist" ? loadPrelistTemplates() : [loadClosingTemplate()];
    setKind(newKind);
    setTemplates(fresh);
    setActiveId(fresh[0]?.id);
    setNewItemText("");
  };

  const save = () => {
    if (kind === "prelist") {
      try { localStorage.setItem(PRELIST_TEMPLATES_KEY, JSON.stringify(templates)); } catch (e) {}
      if (isCloud && updateSetting) updateSetting("prelist_templates", templates);
    } else {
      try { localStorage.setItem(CLOSING_TEMPLATE_KEY, JSON.stringify(templates[0])); } catch (e) {}
      if (isCloud && updateSetting) updateSetting("closing_template", templates[0]);
    }
    onClose();
  };

  const updateTemplate = (id, patch) => setTemplates(templates.map(t => t.id === id ? { ...t, ...patch } : t));
  const addItem = () => {
    if (!newItemText.trim() || !active) return;
    updateTemplate(active.id, { items: [...active.items, newItemText.trim()] });
    setNewItemText("");
  };
  const removeItem = (i) => updateTemplate(active.id, { items: active.items.filter((_, idx) => idx !== i) });
  const updateItem = (i, text) => updateTemplate(active.id, { items: active.items.map((v, idx) => idx === i ? text : v) });
  const addTemplate = () => {
    const t = { id: `tpl_${newId()}`, name: "New Template", items: [] };
    setTemplates([...templates, t]);
    setActiveId(t.id);
  };
  const removeTemplate = (id) => {
    if (templates.length <= 1) { alert("You need at least one template."); return; }
    if (!confirm("Delete this template?")) return;
    const next = templates.filter(t => t.id !== id);
    setTemplates(next);
    setActiveId(next[0]?.id);
  };

  return (
    <div style={styles.modalBackdrop} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Templates</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>
              Edit Checklists
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={{ display: "flex", gap: 6, padding: "0 20px", borderBottom: "1px solid var(--ink-line)" }}>
          <button onClick={() => switchKind("prelist")}
            style={{
              padding: "10px 14px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              fontSize: 13,
              fontWeight: kind === "prelist" ? 600 : 400,
              color: kind === "prelist" ? "var(--ink)" : "var(--ink-soft)",
              borderBottom: kind === "prelist" ? "2px solid var(--accent)" : "2px solid transparent",
              marginBottom: -1,
            }}>
            Pre-Listing
          </button>
          <button onClick={() => switchKind("closing")}
            style={{
              padding: "10px 14px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              fontSize: 13,
              fontWeight: kind === "closing" ? 600 : 400,
              color: kind === "closing" ? "var(--ink)" : "var(--ink-soft)",
              borderBottom: kind === "closing" ? "2px solid var(--accent)" : "2px solid transparent",
              marginBottom: -1,
            }}>
            Closing
          </button>
        </div>
        <div style={styles.modalBody}>
          {kind === "prelist" && (
            <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
              {templates.map(t => (
                <button key={t.id} onClick={() => setActiveId(t.id)}
                  style={{ ...styles.btn, ...(t.id === activeId ? styles.btnPrimary : styles.btnGhost), fontSize: 12 }}>
                  {t.name}
                </button>
              ))}
              <button onClick={addTemplate} style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}>
                <Plus size={12} /> New template
              </button>
            </div>
          )}

          {active && (
            <>
              <Field label="Template name">
                <input type="text" value={active.name}
                  onChange={(e) => updateTemplate(active.id, { name: e.target.value })}
                  style={styles.input} />
              </Field>
              <div style={{ marginTop: 16 }}>
                <div style={styles.formSectionTitle}>Checklist items</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {active.items.map((it, i) => (
                    <div key={i} style={styles.milestoneRow}>
                      <Circle size={14} style={{ color: "var(--ink-soft)" }} />
                      <input type="text" value={it}
                        onChange={(e) => updateItem(i, e.target.value)}
                        style={{ flex: 1, padding: "4px 6px", border: "none", background: "transparent", fontSize: 13, color: "var(--ink)", outline: "none" }} />
                      <button onClick={() => removeItem(i)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }}>
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                  <div style={{ ...styles.addMilestoneRow, marginTop: 4 }}>
                    <input type="text" placeholder="Add an item…" value={newItemText}
                      onChange={(e) => setNewItemText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addItem(); } }}
                      style={{ ...styles.input, flex: 1, padding: "6px 10px", fontSize: 13 }} />
                    <button onClick={addItem} disabled={!newItemText.trim()}
                      style={{ ...styles.btn, ...styles.btnGhost, padding: "6px 10px", fontSize: 12, opacity: newItemText.trim() ? 1 : 0.5 }}>
                      <Plus size={12} /> Add
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
        <div style={styles.modalFooter}>
          {kind === "prelist" && active && templates.length > 1 && (
            <button onClick={() => removeTemplate(active.id)} style={{ ...styles.btn, ...styles.btnDanger }}>
              <Trash2 size={14} /> Delete template
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button onClick={save} style={{ ...styles.btn, ...styles.btnPrimary }}>Save templates</button>
        </div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// EMAIL DRAFTING — opens default mail app with pre-filled email via mailto:
// ════════════════════════════════════════════════════════════════════════════

// Build a milestone list as plain text bullets, sorted by date.
function buildMilestoneLines(txn) {
  return (txn.milestones || [])
    .filter(m => m.date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(m => `  • ${m.label}: ${fmtDate(m.date)}${m.notes ? ` (${m.notes})` : ""}`)
    .join("\n");
}

// Open the default mail app with a pre-filled draft.
function openMailDraft({ to, subject, body }) {
  if (!to) {
    alert("No recipient email available. Please add their email to the transaction first.");
    return;
  }
  const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  // Using an anchor click rather than window.location.href because the latter
  // is blocked in iframes (which is how the artifact runtime renders).
  // Creating + clicking a real <a> is treated as a user-initiated navigation.
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function draftEmailToOtherAgent(txn) {
  const isListing = txn.type === "listing";
  const role = isListing ? "sellingBroker" : "listingBroker";
  const agent = txn.contacts?.[role];
  const to = agent?.email || "";
  const greeting = agent?.name ? `Hi ${agent.name.split(" ")[0]},` : "Hi,";
  const address = txn.address || "the property";
  const milestoneLines = buildMilestoneLines(txn);

  const subject = `${address} — Transaction Timeline`;
  const body = `${greeting}

Looking forward to working with you on ${address}. Here are the key dates from our contract:

${milestoneLines || "(no dates set yet)"}

Please let me know if anything looks off or if you need anything from my side.

Best,
The Jesse Cope Team`;

  openMailDraft({ to, subject, body });
}

function draftEmailToEscrow(txn) {
  const escrow = txn.contacts?.escrow;
  const to = escrow?.email || "";
  const greeting = escrow?.name ? `Hi ${escrow.name.split(" ")[0]},` : "Hi,";
  const address = txn.address || "the property";
  const milestoneLines = buildMilestoneLines(txn);
  const buyerLine = txn.buyerName ? `Buyer: ${txn.buyerName}\n` : "";
  const sellerLine = txn.sellerName ? `Seller: ${txn.sellerName}\n` : "";
  const priceLine = txn.price ? `Purchase Price: ${fmtMoney(txn.price)}\n` : "";

  const subject = `${address} — Opening Escrow / Key Dates`;
  const body = `${greeting}

Here's a new transaction we'd like to open escrow on:

Property: ${address}
${sellerLine}${buyerLine}${priceLine}
Key dates:
${milestoneLines || "(no dates set yet)"}

Please confirm receipt and let me know what you need from us.

Thanks,
The Jesse Cope Team`;

  openMailDraft({ to, subject, body });
}

function draftEmailToLender(txn) {
  const lender = txn.contacts?.lender;
  const to = lender?.email || "";
  const greeting = lender?.name ? `Hi ${lender.name.split(" ")[0]},` : "Hi,";
  const address = txn.address || "the property";
  const milestoneLines = buildMilestoneLines(txn);
  const buyerLine = txn.buyerName ? `Buyer: ${txn.buyerName}\n` : "";
  const priceLine = txn.price ? `Purchase Price: ${fmtMoney(txn.price)}\n` : "";
  const financingLine = txn.financing ? `Financing: ${txn.financing}\n` : "";

  const subject = `${address} — Loan File / Timeline`;
  const body = `${greeting}

Wanted to make sure you have the contract details for this transaction:

Property: ${address}
${buyerLine}${priceLine}${financingLine}
Key dates:
${milestoneLines || "(no dates set yet)"}

Please confirm timeline and let me know if you need anything from buyer.

Thanks,
The Jesse Cope Team`;

  openMailDraft({ to, subject, body });
}

function draftEmailToClient(txn) {
  const isListing = txn.type === "listing";
  const clientName = isListing ? txn.sellerName : txn.buyerName;
  const primary = getPrimaryContact(txn, isListing ? "seller" : "buyer");
  const clientEmail = primary.email;
  const greeting = clientName ? `Hi ${clientName.split(" ")[0]},` : "Hi,";
  const address = txn.address || "your property";
  const milestoneLines = buildMilestoneLines(txn);

  const subject = `Your timeline for ${address}`;
  const body = `${greeting}

Just wanted to make sure you have all the important dates for your transaction at ${address} in one place:

${milestoneLines || "(no dates set yet)"}

You don't have to remember any of these — I'll reach out as each one comes up. But here they are if you'd like to put them on your calendar.

As always, reach out anytime with questions.

Best,
The Jesse Cope Team`;

  openMailDraft({ to: clientEmail, subject, body });
}

function DraftEmailButton({ label, hint, available, onClick }) {
  return (
    <button
      onClick={available ? onClick : undefined}
      disabled={!available}
      style={{
        display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2,
        padding: "10px 12px",
        background: available ? "var(--paper)" : "transparent",
        border: "1px solid var(--ink-line)", borderRadius: 8,
        cursor: available ? "pointer" : "not-allowed",
        opacity: available ? 1 : 0.5,
        textAlign: "left", color: "var(--ink)", transition: "border-color 0.15s",
      }}
      title={available ? `Open mail app with draft for ${hint}` : "Add this contact's email first"}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
        <Mail size={12} /> {label}
      </div>
      <div style={{ fontSize: 11, color: "var(--ink-soft)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>
        {hint}
      </div>
    </button>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// DOCUMENT STORAGE
// Files stored as base64 in localStorage under separate keys (small files only).
// Will use Supabase Storage in cloud mode, localStorage in local mode.
// ════════════════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════════════════
// DOCUMENT STORAGE — localStorage for local mode, Supabase Storage for cloud
// ════════════════════════════════════════════════════════════════════════════
const DOC_BLOB_PREFIX = "jct_doc_blob_";
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB per file in cloud (Supabase free tier limit)
const MAX_LOCAL_FILE_SIZE = 4 * 1024 * 1024; // 4 MB per file when not signed in (browser storage limit)
const MAX_TOTAL_DOC_SIZE = 20 * 1024 * 1024; // 20 MB total when not signed in
const STORAGE_BUCKET = "documents";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const dataUrl = reader.result;
      const base64 = String(dataUrl).split(",")[1] || "";
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.readAsDataURL(blob);
  });
}

function totalDocBytes() {
  // Only meaningful for local mode (cloud has its own quota)
  let total = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(DOC_BLOB_PREFIX)) {
      const v = localStorage.getItem(k) || "";
      total += v.length;
    }
  }
  return total;
}

// Save a document. In cloud mode, uploads the File to Supabase Storage at
// {user_id}/{docId}. In local mode, stores base64 in localStorage.
async function saveDocumentBlob(docId, file, base64, isCloud) {
  if (isCloud) {
    try {
      const user = await getCurrentUser();
      if (!user) throw new Error("Not signed in");
      const path = `${user.id}/${docId}`;
      const { error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(path, file, { upsert: true, contentType: file.type || "application/octet-stream" });
      if (error) throw error;
      return true;
    } catch (e) {
      console.error("Cloud upload failed:", e);
      return false;
    }
  }
  try {
    localStorage.setItem(DOC_BLOB_PREFIX + docId, base64);
    return true;
  } catch (e) {
    return false;
  }
}

// Load a document. Cloud → downloads from Storage and returns base64.
// Local → reads localStorage. Async in both cases.
async function loadDocumentBlob(docId, isCloud) {
  if (isCloud) {
    try {
      const user = await getCurrentUser();
      if (!user) return null;
      const path = `${user.id}/${docId}`;
      const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(path);
      if (error) {
        // Fall back to localStorage in case this is an older doc that wasn't migrated
        const local = localStorage.getItem(DOC_BLOB_PREFIX + docId);
        return local;
      }
      return await blobToBase64(data);
    } catch (e) {
      console.error("Cloud download failed:", e);
      return localStorage.getItem(DOC_BLOB_PREFIX + docId);
    }
  }
  return localStorage.getItem(DOC_BLOB_PREFIX + docId);
}

// Return a real Blob (not base64) for the document. Used by openDocument and
// downloadDocument because browsers REFUSE to navigate to data: URLs larger
// than ~2MB — the old code set win.location.href = "data:application/pdf;base64,..."
// which hung forever on any real-world NWMLS PDF. URL.createObjectURL has no
// size limit.
async function loadDocumentAsBlob(doc, isCloud) {
  if (isCloud) {
    try {
      const user = await getCurrentUser();
      if (!user) return null;
      const path = `${user.id}/${doc.id}`;
      const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(path);
      if (!error && data) return data; // already a Blob
      // Fall back to localStorage for older un-migrated docs
    } catch (e) {
      console.error("Cloud download failed:", e);
    }
  }
  const base64 = localStorage.getItem(DOC_BLOB_PREFIX + doc.id);
  if (!base64) return null;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: doc.type || "application/octet-stream" });
  } catch (e) {
    console.error("base64 → Blob decode failed:", e);
    return null;
  }
}

async function removeDocumentBlob(docId, isCloud) {
  if (isCloud) {
    try {
      const user = await getCurrentUser();
      if (user) {
        const path = `${user.id}/${docId}`;
        await supabase.storage.from(STORAGE_BUCKET).remove([path]);
      }
    } catch (e) { /* swallow */ }
  }
  try { localStorage.removeItem(DOC_BLOB_PREFIX + docId); } catch (e) {}
}

async function downloadDocument(doc, isCloud) {
  const blob = await loadDocumentAsBlob(doc, isCloud);
  if (!blob) {
    alert("Document data not found.");
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = doc.name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Give the browser a moment to start the download, then release the URL
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function openDocument(doc, isCloud) {
  // Open the window FIRST (synchronously, while we're still in the click
  // handler's call stack) — otherwise browsers block popups for async opens.
  const win = window.open("about:blank");
  if (!win) {
    alert("Pop-up blocked. Allow pop-ups for this site, or use Download instead.");
    return;
  }
  try {
    win.document.write('<html><body style="font-family:system-ui;padding:40px;color:#666">Loading document…</body></html>');
  } catch (e) {}

  const blob = await loadDocumentAsBlob(doc, isCloud);
  if (!blob) {
    win.close();
    alert("Document data not found.");
    return;
  }
  // Use an object URL — browsers accept these at any size, unlike data:
  // URLs which are capped at ~2MB and silently fail to navigate above that
  // (the old "stuck on Loading…" bug for any real-world NWMLS PDF).
  const typed = doc.type ? blob : new Blob([blob], { type: doc.type || "application/octet-stream" });
  const url = URL.createObjectURL(typed);
  if (doc.type?.startsWith("image/")) {
    win.document.open();
    win.document.write(`<html><head><title>${escapeHTML(doc.name)}</title></head><body style="margin:0;background:#222;display:flex;align-items:center;justify-content:center;min-height:100vh"><img src="${url}" style="max-width:100%;max-height:100vh" /></body></html>`);
    win.document.close();
  } else if (doc.type === "application/pdf") {
    win.location.href = url;
  } else {
    win.close();
    URL.revokeObjectURL(url);
    downloadDocument(doc, isCloud);
    return;
  }
  // Release the object URL after the tab's had a minute to render it. Can't
  // revoke immediately — the new tab is still loading from it.
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function documentIcon(type, name) {
  if (type?.startsWith("image/")) return "🖼";
  if (type === "application/pdf" || name?.toLowerCase().endsWith(".pdf")) return "📄";
  if (name?.match(/\.(doc|docx)$/i)) return "📝";
  if (name?.match(/\.(xls|xlsx|csv)$/i)) return "📊";
  return "📎";
}

// ─── File section helpers ───────────────────────────────────────────────
// Documents in a listing transaction get sorted into one of three sections.
// Section is auto-assigned on upload (photos go to Photos, others to Documents).
// User can move files between sections via a dropdown on each file.
// Section values: "nwmls" | "photo" | "doc"
function autoSection(mimeType) {
  if (!mimeType) return "doc";
  if (mimeType.startsWith("image/")) return "photo";
  return "doc";
}
// Backfill section on existing docs that pre-date this feature
function withSection(doc) {
  return { ...doc, section: doc.section || autoSection(doc.type) };
}

// Lazy-loaded thumbnail for photos. Loads the base64 blob only when it comes
// into view (or soon after mount) so large galleries don't block rendering.
function PhotoThumbnail({ doc }) {
  const [src, setSrc] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const docWasCloud = doc.cloud === true;
        const base64 = await loadDocumentBlob(doc.id, docWasCloud);
        if (!active) return;
        if (!base64) { setFailed(true); setLoading(false); return; }
        setSrc(`data:${doc.type || "image/jpeg"};base64,${base64}`);
        setLoading(false);
      } catch (e) {
        if (active) { setFailed(true); setLoading(false); }
      }
    })();
    return () => { active = false; };
  }, [doc.id]);

  if (loading) return <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)", fontSize: 10 }}>…</div>;
  if (failed) return <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)", fontSize: 10 }}>?</div>;
  return <img src={src} alt={doc.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />;
}

function DocumentsSection({ txn, onUpdate, isCloud }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  // Backfill section field for docs that pre-date this feature
  const docs = (txn.documents || []).map(withSection);
  const fileInputRef = useRef(null);
  // Track which section an upload is for (set by the per-section upload button)
  const [uploadTargetSection, setUploadTargetSection] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const isListing = txn.type === "listing";

  const handleFiles = async (files, targetSection = null) => {
    setError("");
    if (!files || files.length === 0) return;

    const totalNow = isCloud ? 0 : totalDocBytes();
    const newDocs = [];
    setUploading(true);

    for (const file of files) {
      const sizeLimit = isCloud ? MAX_FILE_SIZE : MAX_LOCAL_FILE_SIZE;
      if (file.size > sizeLimit) {
        setError(`"${file.name}" is too large (${formatFileSize(file.size)}). Max per file is ${formatFileSize(sizeLimit)}.`);
        continue;
      }
      if (!isCloud) {
        const projectedSize = totalNow + (file.size * 1.4);
        if (projectedSize > MAX_TOTAL_DOC_SIZE) {
          setError(`Not enough browser space. Total documents would exceed ${formatFileSize(MAX_TOTAL_DOC_SIZE)}. Sign in to use cloud storage.`);
          continue;
        }
      }

      try {
        const base64 = isCloud ? null : await fileToBase64(file);
        const docId = newId();
        const saved = await saveDocumentBlob(docId, file, base64, isCloud);
        if (!saved) {
          setError(`Couldn't save "${file.name}".`);
          continue;
        }
        newDocs.push({
          id: docId,
          name: file.name,
          type: file.type || "application/octet-stream",
          size: file.size,
          addedAt: new Date().toISOString(),
          cloud: !!isCloud,
          // If targetSection specified, use it; otherwise auto by MIME
          section: targetSection || autoSection(file.type),
        });
      } catch (e) {
        setError(`Failed to upload "${file.name}": ${e.message}`);
      }
    }

    if (newDocs.length > 0) {
      onUpdate({ ...txn, documents: [...docs, ...newDocs] });
    }
    setUploading(false);
    setUploadTargetSection(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const removeDoc = async (doc) => {
    if (!confirm(`Remove "${doc.name}"? This deletes the file — it can't be undone.`)) return;
    const docWasCloud = doc.cloud === true || (doc.cloud === undefined && isCloud);
    await removeDocumentBlob(doc.id, docWasCloud);
    onUpdate({ ...txn, documents: docs.filter(d => d.id !== doc.id) });
  };

  const renameDoc = (doc) => {
    const newName = prompt("Rename document:", doc.name);
    if (!newName || newName === doc.name) return;
    onUpdate({ ...txn, documents: docs.map(d => d.id === doc.id ? { ...d, name: newName } : d) });
  };

  // Change which section a file lives in. Clears isCover if moving out of Photos.
  const changeSection = (docId, newSection) => {
    onUpdate({
      ...txn,
      documents: docs.map(d =>
        d.id === docId
          ? { ...d, section: newSection, isCover: newSection === "photo" ? d.isCover : false }
          : d
      ),
    });
  };

  // Set a single photo as the cover (clears cover flag on others)
  const setCover = (docId) => {
    onUpdate({
      ...txn,
      documents: docs.map(d => ({ ...d, isCover: d.id === docId })),
    });
  };

  const openDoc = (doc) => openDocument(doc, doc.cloud === true || (doc.cloud === undefined && isCloud));
  const downloadDoc = (doc) => downloadDocument(doc, doc.cloud === true || (doc.cloud === undefined && isCloud));

  // Trigger the hidden file input for a specific target section
  const openUploadForSection = (section) => {
    setUploadTargetSection(section);
    // Needs a tick so state updates before click dispatches
    setTimeout(() => fileInputRef.current?.click(), 0);
  };

  // Shared file-row renderer (used in NWMLS and Documents sections)
  const renderFileRow = (doc) => (
    <div key={doc.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
      <div style={{ fontSize: 20 }}>{documentIcon(doc.type, doc.name)}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{doc.name}</div>
        <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>
          {formatFileSize(doc.size)} · {fmtDate(doc.addedAt?.split("T")[0])}
        </div>
      </div>
      {isListing && (
        <select
          value={doc.section}
          onChange={(e) => changeSection(doc.id, e.target.value)}
          style={{ fontSize: 11, padding: "3px 6px", border: "1px solid var(--ink-line)", borderRadius: 4, background: "var(--paper)", color: "var(--ink-soft)" }}
          title="Move to a different section"
        >
          <option value="nwmls">NWMLS Printout</option>
          <option value="photo">Photos</option>
          <option value="doc">Documents</option>
        </select>
      )}
      <button onClick={() => openDoc(doc)} style={{ ...styles.btn, ...styles.btnGhost, padding: "4px 10px", fontSize: 11 }} title="Open in new tab">
        Open
      </button>
      <button onClick={() => downloadDoc(doc)} style={{ ...styles.btn, ...styles.btnGhost, padding: "4px 10px", fontSize: 11 }} title="Download">
        <Download size={11} />
      </button>
      <button onClick={() => renameDoc(doc)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }} title="Rename">
        <Edit3 size={12} />
      </button>
      <button onClick={() => removeDoc(doc)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }} title="Remove">
        <X size={12} />
      </button>
    </div>
  );

  // Photo tile (thumbnail with cover-star + delete overlay)
  const renderPhotoTile = (doc) => (
    <div key={doc.id} style={{ position: "relative", width: 110, height: 110, borderRadius: 8, overflow: "hidden", background: "var(--paper)", border: doc.isCover ? "2px solid var(--accent)" : "1px solid var(--ink-line)" }}>
      <div style={{ position: "absolute", inset: 0 }}>
        <PhotoThumbnail doc={doc} />
      </div>
      {doc.isCover && (
        <div style={{ position: "absolute", top: 4, left: 4, fontSize: 10, padding: "2px 6px", background: "var(--accent)", color: "#fff", borderRadius: 4, fontWeight: 600 }}>
          COVER
        </div>
      )}
      <div style={{ position: "absolute", top: 4, right: 4, display: "flex", gap: 2 }}>
        <button onClick={() => setCover(doc.id)} title={doc.isCover ? "This is the cover" : "Set as cover"}
          style={{ background: "rgba(255,255,255,0.9)", border: "none", borderRadius: 4, padding: "2px 5px", cursor: "pointer", fontSize: 12 }}>
          {doc.isCover ? "★" : "☆"}
        </button>
        <button onClick={() => removeDoc(doc)} title="Remove"
          style={{ background: "rgba(255,255,255,0.9)", border: "none", borderRadius: 4, padding: "2px 5px", cursor: "pointer" }}>
          <X size={10} />
        </button>
      </div>
      <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: "3px 6px", background: "rgba(0,0,0,0.55)", color: "#fff", fontSize: 9, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {doc.name}
      </div>
    </div>
  );

  // Reusable upload box used by each section
  const uploadBox = (section, label, accept) => (
    <button
      onClick={() => openUploadForSection(section)}
      disabled={uploading}
      style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 14px", fontSize: 13, width: "100%", justifyContent: "center", opacity: uploading ? 0.6 : 1 }}
    >
      {uploading && uploadTargetSection === section
        ? <><Loader2 size={13} className="spin" /> Uploading…</>
        : <><Upload size={13} /> {label}</>}
    </button>
  );

  // Hidden input dynamically restricted by uploadTargetSection
  const inputAccept = uploadTargetSection === "photo"
    ? ".png,.jpg,.jpeg,.gif,.webp"
    : uploadTargetSection === "nwmls"
      ? ".pdf"
      : ".pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt";

  const hiddenInput = (
    <input
      ref={fileInputRef}
      type="file"
      multiple
      accept={inputAccept}
      onChange={(e) => handleFiles(e.target.files, uploadTargetSection)}
      style={{ display: "none" }}
    />
  );

  const footerInfo = (
    <>
      <div style={{ marginTop: 10, fontSize: 11, color: "var(--ink-soft)", display: "flex", justifyContent: "space-between" }}>
        <span>Max {formatFileSize(isCloud ? MAX_FILE_SIZE : MAX_LOCAL_FILE_SIZE)} per file</span>
        {!isCloud && (
          <span style={{ fontWeight: 500 }}>
            {formatFileSize(totalDocBytes())} of {formatFileSize(MAX_TOTAL_DOC_SIZE)} used
          </span>
        )}
      </div>
      <div style={{ marginTop: 4, fontSize: 11, color: "var(--ink-soft)" }}>
        {isCloud
          ? "☁ Stored in cloud — syncs across all your devices."
          : "📍 Stored on this device only. Sign in for cloud sync."}
      </div>
    </>
  );

  // ───── BUYER TRANSACTIONS: single flat Documents list (unchanged behavior)
  if (!isListing) {
    return (
      <div style={{ marginTop: 28 }}>
        <div style={styles.formSectionTitle}>
          <FileText size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Documents {docs.length > 0 && <span style={{ color: "var(--ink-soft)", fontWeight: 400, marginLeft: 6 }}>({docs.length})</span>}
        </div>
        <div
          style={{ padding: 14, background: "var(--paper-soft)", border: dragActive ? "1px dashed var(--accent)" : "1px solid var(--ink-line)", borderRadius: 12, transition: "border 0.15s" }}
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => { e.preventDefault(); setDragActive(false); handleFiles(e.dataTransfer.files); }}
        >
          {docs.length === 0 && !uploading && (
            <div style={{ textAlign: "center", padding: "16px 0", color: "var(--ink-soft)", fontSize: 13 }}>
              No documents yet. Drag files here or click below to upload.
            </div>
          )}
          {docs.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
              {docs.map(renderFileRow)}
            </div>
          )}
          {hiddenInput}
          {uploadBox(null, "Upload files")}
          {error && (
            <div style={{ marginTop: 10, padding: "8px 12px", background: "rgba(196, 96, 47, 0.1)", border: "1px solid var(--accent-soft)", borderRadius: 6, color: "var(--accent)", fontSize: 12 }}>
              {error}
            </div>
          )}
          {footerInfo}
        </div>
      </div>
    );
  }

  // ───── LISTING TRANSACTIONS: three-section Listing Files view
  const nwmlsDocs = docs.filter(d => d.section === "nwmls");
  const photoDocs = docs.filter(d => d.section === "photo");
  const otherDocs = docs.filter(d => d.section === "doc");

  const sectionCard = (title, count, children) => (
    <div style={{ marginBottom: 14, padding: 12, background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
      <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 10 }}>
        {title}{count > 0 && <span style={{ fontWeight: 400, marginLeft: 6 }}>({count})</span>}
      </div>
      {children}
    </div>
  );

  return (
    <div style={{ marginTop: 28 }}>
      <div style={styles.formSectionTitle}>
        <FileText size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Listing Files {docs.length > 0 && <span style={{ color: "var(--ink-soft)", fontWeight: 400, marginLeft: 6 }}>({docs.length})</span>}
      </div>
      <div style={{ padding: 14, background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12 }}>

        {/* NWMLS Printout */}
        {sectionCard("NWMLS Listing Printout", nwmlsDocs.length, (
          <>
            {nwmlsDocs.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                {nwmlsDocs.map(renderFileRow)}
              </div>
            )}
            {nwmlsDocs.length === 0 && (
              <div style={{ textAlign: "center", padding: "10px 0", color: "var(--ink-soft)", fontSize: 12, marginBottom: 10 }}>
                Upload the NWMLS listing printout (PDF)
              </div>
            )}
            {uploadBox("nwmls", "Upload NWMLS printout")}
          </>
        ))}

        {/* Photos */}
        {sectionCard("Photos", photoDocs.length, (
          <>
            {photoDocs.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                {photoDocs.map(renderPhotoTile)}
              </div>
            )}
            {photoDocs.length === 0 && (
              <div style={{ textAlign: "center", padding: "10px 0", color: "var(--ink-soft)", fontSize: 12, marginBottom: 10 }}>
                No photos yet. Upload listing photos below — tap ★ to set a cover photo.
              </div>
            )}
            {uploadBox("photo", "Upload photos")}
          </>
        ))}

        {/* Documents */}
        {sectionCard("Documents", otherDocs.length, (
          <>
            {otherDocs.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                {otherDocs.map(renderFileRow)}
              </div>
            )}
            {otherDocs.length === 0 && (
              <div style={{ textAlign: "center", padding: "10px 0", color: "var(--ink-soft)", fontSize: 12, marginBottom: 10 }}>
                Signed contracts, inspection reports, etc.
              </div>
            )}
            {uploadBox("doc", "Upload documents")}
          </>
        ))}

        {hiddenInput}

        {error && (
          <div style={{ marginTop: 10, padding: "8px 12px", background: "rgba(196, 96, 47, 0.1)", border: "1px solid var(--accent-soft)", borderRadius: 6, color: "var(--accent)", fontSize: 12 }}>
            {error}
          </div>
        )}
        {footerInfo}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// PRINT VIEW — clean letter-sized one-pager
// ════════════════════════════════════════════════════════════════════════════
function printTransaction(txn) {
  const w = window.open("", "_blank", "width=900,height=1100");
  if (!w) { alert("Pop-up blocked — please allow pop-ups for this page."); return; }
  const safe = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const m = (k, v) => v ? `<tr><td>${safe(k)}</td><td><strong>${safe(v)}</strong></td></tr>` : "";

  const milestoneRows = txn.milestones.filter(ms => ms.date).map(ms => {
    const check = ms.complete ? "✓" : "○";
    const note = ms.notes ? ` — ${safe(ms.notes)}` : "";
    return `<tr><td style="width:24px;color:${ms.complete ? '#c4602f' : '#6b7585'}">${check}</td><td>${safe(ms.label)}</td><td style="text-align:right;font-variant-numeric:tabular-nums">${fmtDate(ms.date)}${note}</td></tr>`;
  }).join("");

  const contactRows = CONTACT_ROLES.map(role => {
    const c = txn.contacts?.[role.key];
    if (!c || !c.name) return "";
    return `<tr><td>${safe(role.label)}</td><td><strong>${safe(c.name)}</strong>${c.company ? `, ${safe(c.company)}` : ""}<br/><span style="color:#6b7585;font-size:12px">${[c.phone, c.email].filter(Boolean).map(safe).join(" · ")}</span></td></tr>`;
  }).filter(Boolean).join("");

  const html = `<!doctype html><html><head><title>${safe(txn.address || "Transaction")}</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Manrope:wght@400;500;600&display=swap');
* { box-sizing: border-box; }
body { font-family: 'Manrope', system-ui, sans-serif; max-width: 760px; margin: 0 auto; padding: 32px 40px; color: #1a2c47; font-size: 13px; line-height: 1.45; }
.header { border-bottom: 2px solid #1a2c47; padding-bottom: 16px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: flex-end; }
h1 { font-family: 'Fraunces', Georgia, serif; font-size: 26px; font-weight: 500; margin: 0; letter-spacing: -0.02em; line-height: 1.1; }
.eyebrow { font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: #6b7585; font-weight: 600; margin-bottom: 4px; }
.subhead { color: #6b7585; font-size: 13px; margin-top: 4px; }
h2 { font-family: 'Fraunces', Georgia, serif; font-size: 14px; font-weight: 600; margin: 24px 0 8px 0; padding-bottom: 6px; border-bottom: 1px solid #d3d7df; text-transform: uppercase; letter-spacing: 0.08em; color: #6b7585; }
table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
td { padding: 5px 8px; vertical-align: top; }
td:first-child { color: #6b7585; width: 38%; font-size: 12px; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.cols h2 { margin-top: 0; }
.notes-block { padding: 12px 14px; background: #f5f6f8; border: 1px solid #d3d7df; border-radius: 6px; white-space: pre-wrap; font-size: 12px; }
.footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #d3d7df; color: #6b7585; font-size: 10px; display: flex; justify-content: space-between; }
@media print { body { padding: 12px 20px; } .no-print { display: none; } }
</style></head><body>
<div class="header">
  <div>
    <div class="eyebrow">The Jesse Cope Team · ${txn.type === "listing" ? "Listing" : "Buyer"} Transaction</div>
    <h1>${safe(txn.address || "Property")}</h1>
    <div class="subhead">${safe([txn.city, txn.state, txn.zip].filter(Boolean).join(", "))}</div>
  </div>
  <div style="text-align:right;font-size:11px;color:#6b7585">
    Status: <strong style="color:#1a2c47">${safe((STATUS_OPTIONS.find(s => s.value === txn.status) || {}).label || "—")}</strong><br/>
    Printed: ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
  </div>
</div>

<div class="cols">
  <div>
    <h2>Parties</h2>
    <table>
      ${m("Seller", txn.sellerName)}
      ${(txn.sellerContactsList || []).map(c => m(
        c.role || "Contact",
        [c.name, c.phone, c.email].filter(Boolean).join(" · ")
      )).join("")}
      ${m("Buyer", txn.buyerName)}
      ${(txn.buyerContactsList || []).map(c => m(
        c.role || "Contact",
        [c.name, c.phone, c.email].filter(Boolean).join(" · ")
      )).join("")}
    </table>
  </div>
  <div>
    <h2>Financial</h2>
    <table>
      ${txn.listPrice ? m("List Price", fmtMoney(txn.listPrice)) : ""}
      ${m("Purchase Price", fmtMoney(txn.price))}
      ${m("Earnest Money", txn.earnestMoney ? fmtMoney(txn.earnestMoney) : "")}
      ${m("Down Payment", txn.downPayment ? fmtMoney(txn.downPayment) : "")}
      ${m("Closing Costs", txn.closingCosts ? fmtMoney(txn.closingCosts) : "")}
      ${m("Financing", txn.financing)}
      ${m("Listing Side", txn.listingCommission ? txn.listingCommission + "%" : "")}
      ${m("Buying Side", txn.buyingCommission ? txn.buyingCommission + "%" : "")}
      ${m("Mutual Acceptance", txn.contractDate ? fmtDate(txn.contractDate) : "")}
      ${m("Closing", txn.closingDate ? fmtDate(txn.closingDate) : "")}
    </table>
  </div>
</div>

${milestoneRows ? `<h2>Timeline</h2><table>${milestoneRows}</table>` : ""}

${contactRows ? `<h2>Contacts</h2><table>${contactRows}</table>` : ""}

${txn.includedItems ? `<h2>Included Items</h2><div class="notes-block">${safe(txn.includedItems)}</div>` : ""}

${txn.notes ? `<h2>Notes</h2><div class="notes-block">${safe(txn.notes)}</div>` : ""}

<div class="footer">
  <div>The Jesse Cope Team</div>
  <div>Page 1 of 1</div>
</div>
<script>window.onload = function() { setTimeout(function() { window.print(); }, 400); };</script>
</body></html>`;

  w.document.write(html);
  w.document.close();
}

// ════════════════════════════════════════════════════════════════════════════
// CLIENT PORTAL MANAGER — per-transaction access (data model ready, login in Phase 2)
// ════════════════════════════════════════════════════════════════════════════
// ─── Portal token generation ─────────────────────────────────────────────
// Generates a long, unguessable random token used as a portal access key.
// Format: 8 random URL-safe segments, joined with "-", ~64 characters.
function generatePortalToken() {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const segment = () => Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return [segment(), segment(), segment(), segment()].join("-");
}

function PortalLinkBox({ portalToken, onGenerate, onRegenerate }) {
  const [copied, setCopied] = useState(false);
  const portalUrl = portalToken ? `${window.location.origin}/#/portal/${portalToken}` : "";

  const copy = () => {
    if (!portalUrl) return;
    navigator.clipboard.writeText(portalUrl).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 2000); },
      () => alert("Couldn't copy. Select the link manually and copy.")
    );
  };

  if (!portalToken) {
    return (
      <div style={{ marginBottom: 16, padding: 14, background: "var(--paper)", border: "1px dashed var(--ink-line)", borderRadius: 8 }}>
        <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 10 }}>
          No portal link generated yet. Click below to create a unique link for this transaction.
        </div>
        <button onClick={onGenerate} style={{ ...styles.btn, ...styles.btnPrimary, fontSize: 12 }}>
          Generate Portal Link
        </button>
      </div>
    );
  }

  return (
    <div style={{ marginBottom: 16, padding: 14, background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
      <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 8 }}>
        Portal Link
      </div>
      <div style={{ fontSize: 11, color: "var(--ink)", padding: "8px 10px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 6, wordBreak: "break-all", fontFamily: "monospace", marginBottom: 8 }}>
        {portalUrl}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button onClick={copy} style={{ ...styles.btn, ...styles.btnPrimary, fontSize: 12 }}>
          {copied ? "✓ Copied" : "Copy Link"}
        </button>
        <a href={portalUrl} target="_blank" rel="noopener noreferrer"
          style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12, textDecoration: "none" }}>
          Preview as Client
        </a>
        <button onClick={onRegenerate} style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}>
          Regenerate
        </button>
      </div>
      <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 8, lineHeight: 1.5 }}>
        Email or text this link to your client. Anyone with the link can view (but not edit) this transaction. Regenerate to revoke an old link.
      </div>
    </div>
  );
}

function ClientPortalSection({ txn, onUpdate }) {
  const portal = txn.clientPortal || { enabled: false, clients: [], visibleMilestones: [], clientNotes: "", showFinancials: true };
  // Inline form for adding a new client — replaces the browser prompt() calls,
  // which were unreliable and caused the modal to feel like it was closing.
  const [showAddClient, setShowAddClient] = useState(false);
  const [newClientEmail, setNewClientEmail] = useState("");
  const [newClientName, setNewClientName] = useState("");

  // clientNotes uses local state with a debounced cloud save so typing doesn't
  // trigger a save on every keystroke (which was making the textarea lag and
  // jump). This matches the pattern Quick Notes uses.
  const [notesLocal, setNotesLocal] = useState(portal.clientNotes || "");
  const notesDebounceRef = useRef(null);

  // Pull in external changes from cloud realtime — but only if we're not
  // actively editing (avoid clobbering user's in-progress typing).
  useEffect(() => {
    if (notesDebounceRef.current === null) {
      setNotesLocal(portal.clientNotes || "");
    }
  }, [portal.clientNotes]);

  const updatePortal = (patch) => onUpdate({ ...txn, clientPortal: { ...portal, ...patch } });

  const handleNotesChange = (e) => {
    const v = e.target.value;
    setNotesLocal(v);
    if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current);
    notesDebounceRef.current = setTimeout(() => {
      updatePortal({ clientNotes: v });
      notesDebounceRef.current = null;
    }, 800);
  };

  const addClient = () => {
    const email = newClientEmail.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      alert("Please enter a valid email address.");
      return;
    }
    const name = newClientName.trim() || email.split("@")[0];
    updatePortal({
      clients: [...portal.clients, { id: newId(), email, name, addedAt: new Date().toISOString() }],
    });
    setNewClientEmail("");
    setNewClientName("");
    setShowAddClient(false);
  };
  const removeClient = (id) => {
    if (!confirm("Revoke this client's access?")) return;
    updatePortal({ clients: portal.clients.filter(c => c.id !== id) });
  };
  const toggleMilestone = (msId) => {
    const visible = portal.visibleMilestones || [];
    updatePortal({
      visibleMilestones: visible.includes(msId) ? visible.filter(x => x !== msId) : [...visible, msId],
    });
  };

  return (
    <div style={{ marginTop: 28 }}>
      <div style={styles.formSectionTitle}>
        <Users size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Client Portal Access
      </div>
      <div style={{ padding: 16, background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={portal.enabled} onChange={(e) => updatePortal({ enabled: e.target.checked })} />
            <span style={{ fontSize: 13, fontWeight: 500 }}>Enable client portal for this transaction</span>
          </label>
          <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 4, background: portal.enabled ? "rgba(123, 154, 90, 0.15)" : "rgba(107, 117, 133, 0.1)", color: portal.enabled ? "#5d7a44" : "var(--ink-soft)", fontWeight: 600 }}>
            {portal.enabled ? "ACTIVE" : "INACTIVE"}
          </span>
        </div>
        <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 16, lineHeight: 1.5 }}>
          Generates a unique view-only link your client can use to see this transaction's status, timeline, and documents. No client login required — just send them the link.
        </div>

        {portal.enabled && (
          <>
            {/* ─── Portal link section ───────────────────────────────────────
                Token is auto-generated when portal is enabled. Broker can copy the
                link, regenerate it to revoke access, or open it in a new tab to
                preview what the client sees. */}
            <PortalLinkBox
              portalToken={txn.portalToken}
              onGenerate={() => onUpdate({ ...txn, portalToken: generatePortalToken() })}
              onRegenerate={() => {
                if (confirm("Regenerate the link? The old link will stop working immediately.")) {
                  onUpdate({ ...txn, portalToken: generatePortalToken() });
                }
              }}
            />

            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 8 }}>
                Clients with access
              </div>
              {(portal.clients || []).length === 0 && (
                <div style={{ fontSize: 12, color: "var(--ink-soft)", fontStyle: "italic", marginBottom: 8 }}>
                  No clients added yet.
                </div>
              )}
              {(portal.clients || []).map(c => (
                <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0" }}>
                  <UserCircle2 size={16} style={{ color: "var(--ink-soft)" }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{c.name}</div>
                    <div style={{ fontSize: 11, color: "var(--ink-soft)" }}>{c.email}</div>
                  </div>
                  <button onClick={() => removeClient(c.id)} style={{ background: "transparent", border: "none", color: "var(--ink-soft)", padding: 4, cursor: "pointer" }}>
                    <X size={14} />
                  </button>
                </div>
              ))}
              {!showAddClient ? (
                <button onClick={() => setShowAddClient(true)} style={{ ...styles.btn, ...styles.btnGhost, padding: "6px 12px", fontSize: 12, marginTop: 8 }}>
                  <Plus size={12} /> Add client
                </button>
              ) : (
                <div style={{ marginTop: 8, padding: 12, background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 8 }}>New Client</div>
                  <input
                    type="email"
                    value={newClientEmail}
                    onChange={(e) => setNewClientEmail(e.target.value)}
                    placeholder="Email address"
                    style={{ ...styles.input, marginBottom: 6 }}
                    autoFocus
                  />
                  <input
                    type="text"
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="Display name (optional)"
                    style={{ ...styles.input, marginBottom: 8 }}
                  />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button onClick={addClient} style={{ ...styles.btn, ...styles.btnPrimary, fontSize: 12, flex: 1 }}>
                      Add Client
                    </button>
                    <button onClick={() => { setShowAddClient(false); setNewClientEmail(""); setNewClientName(""); }}
                      style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 8 }}>
                What clients can see
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13, padding: "4px 0" }}>
                <input type="checkbox" checked={portal.showFinancials !== false}
                  onChange={(e) => updatePortal({ showFinancials: e.target.checked })} />
                Show price, earnest money, down payment, closing costs
              </label>
              <div style={{ marginTop: 8, padding: "8px 12px", background: "rgba(196, 96, 47, 0.06)", border: "1px solid var(--accent-soft)", borderRadius: 6, fontSize: 12, color: "var(--ink)", display: "flex", alignItems: "center", gap: 8 }}>
                🔒 <span><strong>Commission is always hidden from clients</strong> — listing side %, buying side %, and any commission amount are never shown in the portal, even if financials are enabled above.</span>
              </div>
              <div style={{ marginTop: 10, fontSize: 12, color: "var(--ink-soft)" }}>Milestones visible to clients:</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                {txn.milestones.map(ms => (
                  <label key={ms.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer", padding: "3px 0" }}>
                    <input type="checkbox"
                      checked={(portal.visibleMilestones || []).includes(ms.id)}
                      onChange={() => toggleMilestone(ms.id)} />
                    {ms.label}
                    {ms.date && <span style={{ color: "var(--ink-soft)", fontSize: 11 }}>· {fmtDate(ms.date)}</span>}
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 8 }}>
                Notes to Client
              </div>
              <textarea
                value={notesLocal}
                onChange={handleNotesChange}
                placeholder="Updates, reminders, or messages the client will see. Separate from your private notes."
                style={{ ...styles.input, minHeight: 80, resize: "vertical", fontFamily: "var(--font-body)" }} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// FORM MODAL (full edit)
// ════════════════════════════════════════════════════════════════════════════
function FormModal({ txn, onClose, onSave, contactDirectory = [] }) {
  const [form, setForm] = useState(txn);
  const [parsing, setParsing] = useState(null); // null | "listing" | "purchase"
  const [parseError, setParseError] = useState("");
  const [parseSuccess, setParseSuccess] = useState("");
  const [autoFillState, setAutoFillState] = useState({ loading: false, msg: "" });
  const [newMilestoneLabel, setNewMilestoneLabel] = useState("");
  // Track whether the form has been edited so we can warn before losing changes.
  const [isDirty, setIsDirty] = useState(false);
  const listingInputRef  = useRef(null);
  const purchaseInputRef = useRef(null);

  const isNew = !(txn.address || txn.sellerName || txn.buyerName || txn.price);

  // Wrap onClose with confirmation if the form has unsaved changes.
  const safeClose = () => {
    if (isDirty) {
      if (!confirm("Discard your changes? Anything you haven't saved will be lost.")) return;
    }
    onClose();
  };

  const handleUpload = async (e, kind) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsing(kind); setParseError(""); setParseSuccess("");
    try {
      const extracted = kind === "listing"
        ? await parseListingAgreement(file)
        : await parsePurchaseContract(file);
      const merged = kind === "listing"
        ? applyListingAgreement(form, extracted)
        : applyPurchaseContract(form, extracted);
      setForm(merged);
      setIsDirty(true);
      setParseSuccess(kind === "listing"
        ? "Listing agreement parsed — review fields below."
        : "Purchase contract parsed — review the timeline and save.");
      setTimeout(() => setParseSuccess(""), 6000);
    } catch (err) {
      setParseError(err.message || "Could not parse document.");
    } finally {
      setParsing(null);
      if (listingInputRef.current)  listingInputRef.current.value = "";
      if (purchaseInputRef.current) purchaseInputRef.current.value = "";
    }
  };

  const update = (field, value) => { setForm({ ...form, [field]: value }); setIsDirty(true); };
  const updateContact = (role, field, value) => {
    setForm({
      ...form,
      contacts: { ...form.contacts, [role]: { ...form.contacts[role], [field]: value } },
    });
    setIsDirty(true);
  };
  const updateMilestone = (id, field, value) => {
    setForm({
      ...form,
      milestones: form.milestones.map(m => m.id === id ? { ...m, [field]: value } : m),
    });
    setIsDirty(true);
  };
  const addCustomMilestone = () => {
    if (!newMilestoneLabel.trim()) return;
    setForm({
      ...form,
      milestones: [...form.milestones, {
        id: newId(), label: newMilestoneLabel.trim(),
        date: "", complete: false, notes: "", custom: true,
        reminderDays: DEFAULT_REMINDER_DAYS,
      }],
    });
    setNewMilestoneLabel("");
    setIsDirty(true);
  };
  const removeMilestone = (id) => {
    setForm({
      ...form,
      milestones: form.milestones.filter(m => m.id !== id),
    });
    setIsDirty(true);
  };

  return (
    <div style={styles.modalBackdrop} onClick={safeClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>{form.type === "listing" ? "Listing" : "Buyer Transaction"}</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--ink)" }}>
              {isNew ? "New Transaction" : "Edit Transaction"}
            </div>
          </div>
          <button onClick={safeClose} style={styles.iconBtn}><X size={18} /></button>
        </div>

        <div style={styles.modalBody}>
          {/* Contract auto-fill — type-aware */}
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <Sparkles size={16} style={{ color: "var(--accent)" }} />
              <div style={{ fontWeight: 600, fontSize: 14, color: "var(--ink)" }}>Auto-fill from documents</div>
              <span style={styles.betaTag}>AI</span>
            </div>
            <div style={styles.uploadGrid}>
              {form.type === "listing" && (
                <UploadCard
                  title="Listing Agreement"
                  description="Property, seller, list price, listing date, expiration, commission, your broker info."
                  active={parsing === "listing"}
                  disabled={parsing !== null}
                  inputRef={listingInputRef}
                  onPick={(e) => handleUpload(e, "listing")}
                />
              )}
              <UploadCard
                title="Purchase Contract"
                description={form.type === "listing"
                  ? "Once you're pending — buyer, price, all contingency dates, escrow & lender."
                  : "Buyer, price, all contingency dates, brokers, escrow, and lender."}
                active={parsing === "purchase"}
                disabled={parsing !== null}
                inputRef={purchaseInputRef}
                onPick={(e) => handleUpload(e, "purchase")}
              />
            </div>
            {parseError && (
              <div style={styles.parseError}><AlertCircle size={14} /> {parseError}</div>
            )}
            {parseSuccess && (
              <div style={styles.parseSuccess}>
                <CheckCircle2 size={14} /> {parseSuccess}
              </div>
            )}
          </div>

          {/* Property */}
          <FormSection title="Property" icon={Home}>
            <Field label="Street Address" full>
              <input type="text" value={form.address} onChange={(e) => update("address", e.target.value)} style={styles.input} />
            </Field>
            <Field label="City"><input type="text" value={form.city} onChange={(e) => update("city", e.target.value)} style={styles.input} /></Field>
            <Field label="State"><input type="text" value={form.state} onChange={(e) => update("state", e.target.value)} style={styles.input} maxLength={2} /></Field>
            <Field label="ZIP"><input type="text" value={form.zip} onChange={(e) => update("zip", e.target.value)} style={styles.input} /></Field>
            <Field label="Status">
              <select value={form.status} onChange={(e) => update("status", e.target.value)} style={styles.input}>
                {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </Field>
            {form.type === "listing" && (
              <Field label="Property Website (optional)" full>
                <input type="url" value={form.propertyWebsite || ""}
                       onChange={(e) => update("propertyWebsite", e.target.value)}
                       style={styles.input}
                       placeholder="https://1745-23rd-avenue.remax.com" />
              </Field>
            )}
            {form.type === "listing" && (
              <Field label="Lot Size (vacant land / acreage)" full>
                <input type="text" value={form.lotSize || ""}
                       onChange={(e) => update("lotSize", e.target.value)}
                       style={styles.input}
                       placeholder='e.g. "5 acres", "0.25 acre lot", "10,890 sqft"' />
              </Field>
            )}
            {form.type === "listing" && (
              <Field label="Bedrooms">
                <input type="number" value={form.beds || ""} onChange={(e) => update("beds", e.target.value)}
                       style={styles.input} placeholder="3" min="0" max="20" />
              </Field>
            )}
            {form.type === "listing" && (
              <Field label="Bathrooms">
                <input type="number" value={form.baths || ""} onChange={(e) => update("baths", e.target.value)}
                       style={styles.input} placeholder="2.5" min="0" max="20" step="0.5" />
              </Field>
            )}
            {form.type === "listing" && (
              <Field label="Sqft (living area)">
                <input type="number" value={form.sqft || ""} onChange={(e) => update("sqft", e.target.value)}
                       style={styles.input} placeholder="1850" min="0" />
              </Field>
            )}
            {form.type === "listing" && (
              <Field label="Year Built">
                <input type="number" value={form.yearBuilt || ""} onChange={(e) => update("yearBuilt", e.target.value)}
                       style={styles.input} placeholder="1995" min="1800" max="2100" />
              </Field>
            )}
            {form.type === "listing" && (() => {
              const nwmlsDoc = (form.documents || []).find(d => d.section === "nwmls");
              if (!nwmlsDoc) return null;
              return (
                <div style={{ gridColumn: "1 / -1", marginTop: 8 }}>
                  <button type="button"
                    onClick={async () => {
                      if (autoFillState.loading) return;
                      setAutoFillState({ loading: true, msg: "" });
                      try {
                        const res = await fetch("/api/social-generate", {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({ mode: "parse_nwmls", txnId: form.id, docId: nwmlsDoc.id }),
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.error || "Parse failed");
                        const updates = {};
                        if (data.address) updates.address = data.address;
                        if (data.city) updates.city = data.city;
                        if (data.state) updates.state = data.state;
                        if (data.zip) updates.zip = data.zip;
                        if (data.beds != null && data.beds !== "") updates.beds = String(data.beds);
                        if (data.baths != null && data.baths !== "") updates.baths = String(data.baths);
                        if (data.sqft != null && data.sqft !== "") updates.sqft = String(data.sqft);
                        if (data.lotSize) updates.lotSize = data.lotSize;
                        if (data.listPrice != null && data.listPrice !== "") updates.listPrice = String(data.listPrice);
                        if (data.yearBuilt != null && data.yearBuilt !== "") updates.yearBuilt = String(data.yearBuilt);
                        setForm(prev => ({ ...prev, ...updates }));
                        setIsDirty(true);
                        const filled = Object.keys(updates).join(", ") || "nothing";
                        setAutoFillState({ loading: false, msg: `Filled: ${filled}. Review and save.` });
                        setTimeout(() => setAutoFillState({ loading: false, msg: "" }), 6000);
                      } catch (e) {
                        setAutoFillState({ loading: false, msg: `Error: ${e.message || e}` });
                      }
                    }}
                    style={{ ...styles.btn, ...styles.btnGhost, padding: "8px 14px", fontSize: 13 }}>
                    {autoFillState.loading ? "✨ Reading NWMLS…" : "✨ Auto-fill from NWMLS printout"}
                  </button>
                  {autoFillState.msg && (
                    <div style={{ marginTop: 6, fontSize: 12, color: autoFillState.msg.startsWith("Error") ? "var(--accent)" : "var(--ink-soft)", fontStyle: "italic" }}>
                      {autoFillState.msg}
                    </div>
                  )}
                </div>
              );
            })()}
          </FormSection>

          {/* Parties */}
          <FormSection title="Seller" icon={UserCircle2}>
            <Field label="Seller name" full>
              <input type="text" value={form.sellerName} onChange={(e) => update("sellerName", e.target.value)}
                     style={styles.input} placeholder="e.g. Estate of Robert H. Peterson, or Brian and Angela Nylund" />
            </Field>
            <ContactsList
              contacts={form.sellerContactsList || []}
              onChange={(next) => update("sellerContactsList", next)}
              side="seller"
            />
          </FormSection>

          <FormSection title="Buyer" icon={UserCircle2}>
            <Field label="Buyer name" full>
              <input type="text" value={form.buyerName} onChange={(e) => update("buyerName", e.target.value)}
                     style={styles.input} placeholder="e.g. Jaci and Jared Watson" />
            </Field>
            <ContactsList
              contacts={form.buyerContactsList || []}
              onChange={(next) => update("buyerContactsList", next)}
              side="buyer"
            />
          </FormSection>

          {/* Financial */}
          <FormSection title="Financial" icon={DollarSign}>
            {form.type === "listing" && (
              <Field label="List Price">
                <input type="number" value={form.listPrice} onChange={(e) => update("listPrice", e.target.value)} style={styles.input} placeholder="640000" />
              </Field>
            )}
            <Field label={form.type === "listing" ? "Purchase Price (when pending)" : "Purchase Price"}>
              <input type="number" value={form.price} onChange={(e) => update("price", e.target.value)} style={styles.input} placeholder="640000" />
            </Field>
            <Field label="Earnest Money">
              <input type="number" value={form.earnestMoney} onChange={(e) => update("earnestMoney", e.target.value)} style={styles.input} placeholder="5000" />
            </Field>
            <Field label="Down Payment">
              <input type="number" value={form.downPayment} onChange={(e) => update("downPayment", e.target.value)} style={styles.input} placeholder="70000" />
            </Field>
            <Field label="Closing Costs">
              <input type="number" value={form.closingCosts} onChange={(e) => update("closingCosts", e.target.value)} style={styles.input} placeholder="8500" />
            </Field>
            <Field label="Listing Side %">
              <input type="number" step="0.25" value={form.listingCommission}
                onChange={(e) => update("listingCommission", e.target.value)} style={styles.input} placeholder="2.5" />
            </Field>
            <Field label="Buying Side %">
              <input type="number" step="0.25" value={form.buyingCommission}
                onChange={(e) => update("buyingCommission", e.target.value)} style={styles.input} placeholder="2.5" />
            </Field>
            <Field label="Financing">
              <select value={form.financing} onChange={(e) => update("financing", e.target.value)} style={styles.input}>
                <option value="">—</option>
                {FINANCING_TYPES.map(f => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
          </FormSection>

          {/* Key dates */}
          <FormSection title="Key Dates" icon={Calendar}>
            <Field label="Mutual Acceptance">
              <input type="date" value={form.contractDate} onChange={(e) => update("contractDate", e.target.value)} style={styles.input} />
            </Field>
            <Field label="Closing Date">
              <input type="date" value={form.closingDate} onChange={(e) => update("closingDate", e.target.value)} style={styles.input} />
            </Field>
          </FormSection>

          {/* Milestones */}
          <FormSection title="Milestones & Contingencies" icon={CheckCircle2}>
            <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 10 }}>
              {form.milestones.map(m => (
                <div key={m.id} style={styles.milestoneRowEdit}>
                  {m.informational ? (
                    // Informational milestones are dates only — no checkbox
                    <div style={{ width: 18, height: 18, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)", fontSize: 14 }}>
                      📅
                    </div>
                  ) : (
                    <button type="button" onClick={() => updateMilestone(m.id, "complete", !m.complete)} style={styles.checkBtn}>
                      {m.complete
                        ? <CheckCircle2 size={18} style={{ color: "var(--accent)" }} />
                        : <Circle size={18} style={{ color: "var(--ink-soft)" }} />}
                    </button>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {m.custom ? (
                      <input type="text" value={m.label}
                        onChange={(e) => updateMilestone(m.id, "label", e.target.value)}
                        style={{ ...styles.input, padding: "5px 8px", fontSize: 13, fontWeight: 500 }} />
                    ) : (
                      <div style={{ fontWeight: 500, fontSize: 14, color: m.complete ? "var(--ink-soft)" : "var(--ink)" }}>
                        {m.label}
                        {m.hint && (
                          <span style={{ marginLeft: 8, fontSize: 11, color: "var(--ink-soft)", fontStyle: "italic", fontWeight: 400 }}>
                            {m.hint}
                          </span>
                        )}
                      </div>
                    )}
                    <input type="text" placeholder="Notes (optional)" value={m.notes || ""}
                      onChange={(e) => updateMilestone(m.id, "notes", e.target.value)}
                      style={{ ...styles.input, padding: "5px 8px", fontSize: 12, marginTop: 4, color: "var(--ink-soft)" }} />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
                    {!m.noDate && (
                      <input type="date" value={m.date}
                        onChange={(e) => updateMilestone(m.id, "date", e.target.value)}
                        style={{ ...styles.input, width: 150 }} />
                    )}
                    {!m.informational && !m.noDate && (
                      <div style={styles.reminderInline} title="How many days before this date to remind you">
                        <Bell size={11} style={{ color: "var(--ink-soft)" }} />
                        <input type="number" min="0" max="60"
                          value={m.reminderDays ?? DEFAULT_REMINDER_DAYS}
                          onChange={(e) => updateMilestone(m.id, "reminderDays", e.target.value === "" ? "" : parseInt(e.target.value, 10))}
                          style={styles.reminderInput} />
                        <span>d before</span>
                      </div>
                    )}
                  </div>
                  <button type="button" onClick={() => removeMilestone(m.id)}
                    style={{ ...styles.iconBtn, padding: 6 }}
                    title={m.custom ? "Remove custom milestone" : "Remove (you can add it back later as a custom milestone)"}>
                    <X size={14} />
                  </button>
                </div>
              ))}
              <div style={styles.addMilestoneRow}>
                <input type="text" placeholder="Add custom milestone (e.g. Well Inspection, Survey, HOA Approval)…"
                  value={newMilestoneLabel}
                  onChange={(e) => setNewMilestoneLabel(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomMilestone(); } }}
                  style={{ ...styles.input, flex: 1 }} />
                <button type="button" onClick={addCustomMilestone}
                  disabled={!newMilestoneLabel.trim()}
                  style={{ ...styles.btn, ...styles.btnGhost, opacity: newMilestoneLabel.trim() ? 1 : 0.5 }}>
                  <Plus size={14} /> Add
                </button>
              </div>
            </div>
          </FormSection>

          {/* Contacts */}
          {CONTACT_ROLES.map(role => {
            const Icon = role.icon;
            return (
              <FormSection key={role.key} title={role.label} icon={Icon}>
                <Field label="Name">
                  <SmartContactInput
                    value={form.contacts[role.key].name}
                    onChange={(e) => updateContact(role.key, "name", e.target.value)}
                    onPickContact={(c) => {
                      setForm({
                        ...form,
                        contacts: {
                          ...form.contacts,
                          [role.key]: { name: c.name, company: c.company, phone: c.phone, email: c.email },
                        },
                      });
                      setIsDirty(true);
                    }}
                    directory={contactDirectory}
                  />
                </Field>
                <Field label="Company">
                  <input type="text" value={form.contacts[role.key].company}
                    onChange={(e) => updateContact(role.key, "company", e.target.value)} style={styles.input}
                    placeholder={role.key === "escrow" ? "e.g. Fidelity Title" : role.key === "lender" ? "e.g. Fibre Federal" : "Brokerage"} />
                </Field>
                <Field label="Phone">
                  <input type="tel" value={form.contacts[role.key].phone}
                    onChange={(e) => updateContact(role.key, "phone", e.target.value)} style={styles.input} />
                </Field>
                <Field label="Email">
                  <input type="email" value={form.contacts[role.key].email}
                    onChange={(e) => updateContact(role.key, "email", e.target.value)} style={styles.input} />
                </Field>
              </FormSection>
            );
          })}

          {/* Included items */}
          <FormSection title="Included Items" icon={Package}>
            <Field full>
              <input type="text" value={form.includedItems}
                onChange={(e) => update("includedItems", e.target.value)} style={styles.input}
                placeholder="e.g. Stove, fridge, dishwasher, washer, dryer" />
            </Field>
          </FormSection>

          {/* Notes */}
          <FormSection title="Notes" icon={FileText}>
            <Field full>
              <textarea value={form.notes} onChange={(e) => update("notes", e.target.value)}
                style={{ ...styles.input, minHeight: 90, resize: "vertical", fontFamily: "var(--font-body)" }}
                placeholder="Anything else worth remembering…" />
            </Field>
          </FormSection>
        </div>

        <div style={styles.modalFooter}>
          <button onClick={safeClose} style={{ ...styles.btn, ...styles.btnGhost }}>Cancel</button>
          <button onClick={() => onSave(form)} style={{ ...styles.btn, ...styles.btnPrimary }}>Save Transaction</button>
        </div>
      </div>
    </div>
  );
}

// Name input with autocomplete from the contact directory. Shows matching
// contacts in a dropdown as the user types. Clicking a suggestion fires
// onPickContact with the full contact info — caller is responsible for
// filling all related fields (name/company/phone/email).
function SmartContactInput({ value, onChange, onPickContact, directory }) {
  const [open, setOpen] = useState(false);
  const blurTimerRef = useRef(null);

  const matches = useMemo(() => {
    const q = (value || "").trim().toLowerCase();
    if (!q || !directory) return [];
    return directory
      .filter(c => c.name.toLowerCase().includes(q) && c.name.toLowerCase() !== q)
      .slice(0, 5);
  }, [value, directory]);

  const showDropdown = open && matches.length > 0;

  return (
    <div style={{ position: "relative" }}>
      <input
        type="text"
        value={value}
        onChange={onChange}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // Delay so clicking a suggestion has time to fire onClick before we hide
          blurTimerRef.current = setTimeout(() => setOpen(false), 150);
        }}
        style={styles.input}
        autoComplete="off"
      />
      {showDropdown && (
        <div style={{
          position: "absolute",
          top: "100%",
          left: 0,
          right: 0,
          marginTop: 4,
          background: "var(--paper)",
          border: "1px solid var(--ink-line)",
          borderRadius: 8,
          boxShadow: "0 4px 12px rgba(0,0,0,0.08)",
          zIndex: 50,
          overflow: "hidden",
        }}>
          <div style={{
            padding: "6px 12px",
            fontSize: 10,
            textTransform: "uppercase",
            letterSpacing: "0.08em",
            color: "var(--ink-soft)",
            background: "var(--paper-soft)",
            borderBottom: "1px solid var(--ink-line)",
          }}>
            From your contacts
          </div>
          {matches.map((m, idx) => (
            <button
              key={`${m.name}-${idx}`}
              type="button"
              onMouseDown={(e) => {
                // Use mouseDown (fires before blur) to avoid timing issues
                e.preventDefault();
                if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
                onPickContact(m);
                setOpen(false);
              }}
              style={{
                display: "block",
                width: "100%",
                padding: "10px 12px",
                background: "transparent",
                border: "none",
                borderBottom: idx < matches.length - 1 ? "1px solid var(--ink-line)" : "none",
                textAlign: "left",
                cursor: "pointer",
                color: "var(--ink)",
                fontFamily: "var(--font-body)",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--paper-soft)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{m.name}</div>
              <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 2 }}>
                {[m.company, m.phone, m.email].filter(Boolean).join(" · ") || "—"}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FormSection({ title, icon: Icon, children }) {
  return (
    <div style={{ marginBottom: 28 }}>
      <div style={styles.formSectionTitle}>
        {Icon && <Icon size={11} style={{ marginRight: 6, verticalAlign: -1 }} />}
        {title}
      </div>
      <div style={styles.formGrid}>{children}</div>
    </div>
  );
}

function Field({ label, children, full }) {
  return (
    <label style={{ ...styles.field, ...(full ? { gridColumn: "1 / -1" } : {}) }}>
      {label && <span style={styles.fieldLabel}>{label}</span>}
      {children}
    </label>
  );
}

function UploadCard({ title, description, active, disabled, inputRef, onPick }) {
  return (
    <div style={styles.uploaderBox}>
      <div style={{ fontWeight: 600, fontSize: 13, color: "var(--ink)", marginBottom: 4 }}>
        {title}
      </div>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 12px 0", lineHeight: 1.5, minHeight: 32 }}>
        {description}
      </p>
      <input ref={inputRef} type="file" accept="application/pdf,.pdf"
        onChange={onPick} style={{ display: "none" }} disabled={disabled} />
      <button type="button" onClick={() => inputRef.current?.click()}
        disabled={disabled}
        style={{
          ...styles.btn,
          ...(active ? styles.btnPrimary : styles.btnGhost),
          width: "100%",
          justifyContent: "center",
          opacity: disabled && !active ? 0.5 : 1,
          cursor: disabled ? "wait" : "pointer",
        }}>
        {active
          ? <><Loader2 size={14} className="spin" /> Reading…</>
          : <><Upload size={14} /> Upload PDF</>}
      </button>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// DETAIL MODAL
// ════════════════════════════════════════════════════════════════════════════
function DetailModal({ txn, onClose, onEdit, onDelete, onUpdate, isCloud }) {
  const status = STATUS_OPTIONS.find(s => s.value === txn.status) || STATUS_OPTIONS[0];
  const [showShare, setShowShare] = useState(false);

  const toggleMilestone = (id) => {
    onUpdate({
      ...txn,
      milestones: txn.milestones.map(m => m.id === id ? { ...m, complete: !m.complete } : m),
    });
  };

  const hasContacts = CONTACT_ROLES.some(r => txn.contacts[r.key].name);

  return (
    <div style={styles.modalBackdrop}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
              <div style={{
                ...styles.typePill,
                ...(txn.type === "listing"
                  ? { background: "var(--ink)", color: "var(--paper)" }
                  : { background: "transparent", color: "var(--ink)", border: "1px solid var(--ink)" }),
              }}>
                {txn.type === "listing" ? "LISTING" : "BUYER"}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-soft)" }}>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: status.color }} />
                {status.label}
              </div>
            </div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 26, color: "var(--ink)", lineHeight: 1.2 }}>
              {txn.address || "No address"}
            </div>
            <div style={{ fontSize: 14, color: "var(--ink-soft)", marginTop: 2 }}>
              {[txn.city, txn.state, txn.zip].filter(Boolean).join(", ") || "—"}
            </div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>

        {/* ─── Stage transfer buttons ─────────────────────────────────────
            Quick way to move this transaction between Active / Pending / Closed
            without opening the edit form. Different buttons depending on
            the transaction's current stage. */}
        <div style={{
          display: "flex",
          gap: 8,
          padding: "12px 20px",
          background: "var(--paper-soft)",
          borderBottom: "1px solid var(--ink-line)",
          flexWrap: "wrap",
        }}>
          {isActiveStage(txn) && (
            <button
              onClick={() => onUpdate({ ...txn, status: "pending" })}
              style={{ ...styles.btn, ...styles.btnPrimary, fontSize: 12 }}
              title="Move this transaction to the Pending Transactions tab">
              → Transfer to Pending
            </button>
          )}
          {isPendingStage(txn) && (
            <>
              <button
                onClick={() => onUpdate({ ...txn, status: "active" })}
                style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}
                title="Deal fell through — return to Active Transactions">
                ← Back to Active
              </button>
              <button
                onClick={() => {
                  if (confirm("Mark this transaction as Sold? It will move to the Closed Transactions tab.")) {
                    onUpdate({ ...txn, status: "closed" });
                  }
                }}
                style={{ ...styles.btn, ...styles.btnPrimary, fontSize: 12, background: "#7b9a5a", borderColor: "#7b9a5a" }}
                title="Mark sold and move to Closed">
                ✓ Mark Sold
              </button>
            </>
          )}
          {isClosedStage(txn) && (
            <button
              onClick={() => onUpdate({ ...txn, status: "active" })}
              style={{ ...styles.btn, ...styles.btnGhost, fontSize: 12 }}
              title="Move back to Active">
              ↺ Reopen as Active
            </button>
          )}
        </div>

        <div style={styles.modalBody}>
          {/* Financial snapshot */}
          <div style={styles.factGrid}>
            {/* For a listing with no mutual acceptance yet, show the asking price
                from listPrice. Once the deal goes pending, show list + sold side-by-side. */}
            {txn.type === "listing" && !txn.contractDate ? (
              <Fact icon={DollarSign} label="Asking" value={fmtMoney(txn.listPrice)} />
            ) : (
              <>
                {txn.listPrice && txn.type === "listing" && <Fact icon={DollarSign} label="List Price" value={fmtMoney(txn.listPrice)} />}
                <Fact icon={DollarSign} label="Price" value={fmtMoney(txn.price)} />
              </>
            )}
            {txn.earnestMoney && <Fact icon={PiggyBank} label="Earnest Money" value={fmtMoney(txn.earnestMoney)} />}
            {txn.downPayment && <Fact icon={DollarSign} label="Down Payment" value={fmtMoney(txn.downPayment)} />}
            {txn.closingCosts && <Fact icon={DollarSign} label="Closing Costs" value={fmtMoney(txn.closingCosts)} />}
            {txn.commission && !txn.listingCommission && !txn.buyingCommission && <Fact icon={Percent} label="Commission" value={`${txn.commission}%`} />}
            {txn.listingCommission && <Fact icon={Percent} label="Listing Side" value={`${txn.listingCommission}%`} />}
            {txn.buyingCommission && <Fact icon={Percent} label="Buying Side" value={`${txn.buyingCommission}%`} />}
            {txn.financing && <Fact icon={Landmark} label="Financing" value={txn.financing} />}
            {txn.contractDate && <Fact icon={Calendar} label="Mutual Acceptance" value={fmtDate(txn.contractDate)} />}
            {txn.closingDate && <Fact icon={Calendar} label="Closing" value={fmtDate(txn.closingDate)} />}
          </div>

          {/* Parties */}
          {(txn.sellerName || txn.buyerName
            || (txn.sellerContactsList || []).length > 0 || (txn.buyerContactsList || []).length > 0) && (
            <div style={{ marginTop: 28 }}>
              <div style={styles.formSectionTitle}>
                <UserCircle2 size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Parties
              </div>
              <div style={styles.partyGrid}>
                <PartyCard label="Seller" name={txn.sellerName} contactsList={txn.sellerContactsList} />
                <PartyCard label="Buyer"  name={txn.buyerName}  contactsList={txn.buyerContactsList} />
              </div>
            </div>
          )}

          {/* Milestones */}
          <div style={{ marginTop: 28 }}>
            <div style={styles.formSectionTitle}>
              <CheckCircle2 size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Timeline
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {txn.milestones.map(m => {
                const days = daysUntil(m.date);
                const upcoming = !m.complete && !m.informational && m.date && days !== null;
                return (
                  <div key={m.id} style={styles.milestoneRow}>
                    {m.informational ? (
                      <div style={{ width: 18, height: 18, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)", fontSize: 14 }}>
                        📅
                      </div>
                    ) : (
                      <button onClick={() => toggleMilestone(m.id)} style={styles.checkBtn}>
                        {m.complete
                          ? <CheckCircle2 size={18} style={{ color: "var(--accent)" }} />
                          : <Circle size={18} style={{ color: "var(--ink-soft)" }} />}
                      </button>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 500, color: m.complete ? "var(--ink-soft)" : "var(--ink)" }}>
                        {m.label}
                        {m.custom && <span style={styles.customTag}>custom</span>}
                        {m.hint && (
                          <span style={{ marginLeft: 8, fontSize: 11, color: "var(--ink-soft)", fontStyle: "italic", fontWeight: 400 }}>
                            {m.hint}
                          </span>
                        )}
                      </div>
                      {m.notes && <div style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 2 }}>{m.notes}</div>}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--ink-soft)", fontVariantNumeric: "tabular-nums", minWidth: 130, textAlign: "right" }}>
                      {m.noDate ? "—" : fmtDate(m.date)}
                      {upcoming && (() => {
                        const lead = m.reminderDays ?? DEFAULT_REMINDER_DAYS;
                        return (
                          <span style={{ marginLeft: 8, color: days <= Math.max(lead, 0) ? "var(--accent)" : "var(--ink-soft)", fontWeight: 500 }}>
                            {days < 0 ? `${Math.abs(days)}d late` : days === 0 ? "today" : `${days}d`}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Contacts */}
          {hasContacts && (
            <div style={{ marginTop: 28 }}>
              <div style={styles.formSectionTitle}>
                <Briefcase size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Contacts
              </div>
              <div style={styles.contactGrid}>
                {CONTACT_ROLES.map(role => {
                  const c = txn.contacts[role.key];
                  if (!c.name) return null;
                  return <ContactCard key={role.key} role={role} contact={c} />;
                })}
              </div>
            </div>
          )}

          {/* Pre-listing checklist (only for listings) */}
          {txn.type === "listing" && (
            <ChecklistSection
              title="Pre-Listing Checklist"
              icon={CheckCircle2}
              items={txn.prelistChecklist || []}
              onChange={(items) => onUpdate({ ...txn, prelistChecklist: items })}
              templates={loadPrelistTemplates()}
              onApplyTemplate={(t) => onUpdate({
                ...txn,
                prelistChecklist: t.items.map(text => ({ id: newId(), text, done: false })),
              })}
            />
          )}

          {/* Closing checklist */}
          <ChecklistSection
            title="Closing Checklist"
            icon={CheckCircle2}
            items={txn.closingChecklist || []}
            onChange={(items) => onUpdate({ ...txn, closingChecklist: items })}
            templates={[loadClosingTemplate()]}
            onApplyTemplate={(t) => onUpdate({
              ...txn,
              closingChecklist: t.items.map(text => ({ id: newId(), text, done: false })),
            })}
          />

          {/* Client portal access */}
          <ClientPortalSection txn={txn} onUpdate={onUpdate} />

          {/* Documents — file uploads attached to this transaction */}
          <DocumentsSection txn={txn} onUpdate={onUpdate} isCloud={isCloud} />

          {/* Draft Emails — quick mailto: drafts for common recipients */}
          <div style={{ marginTop: 28 }}>
            <div style={styles.formSectionTitle}>
              <Mail size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Draft Emails
            </div>
            <div style={{ padding: 14, background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 12, lineHeight: 1.5 }}>
                Each button opens your default mail app with a pre-filled email — review, edit if needed, then send from your own email.
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 8 }}>
                <DraftEmailButton
                  label={txn.type === "listing" ? "Buyer's Agent" : "Listing Agent"}
                  hint={(txn.type === "listing" ? txn.contacts?.sellingBroker : txn.contacts?.listingBroker)?.email || "no email on file"}
                  available={!!(txn.type === "listing" ? txn.contacts?.sellingBroker?.email : txn.contacts?.listingBroker?.email)}
                  onClick={() => draftEmailToOtherAgent(txn)}
                />
                <DraftEmailButton
                  label="Escrow"
                  hint={txn.contacts?.escrow?.email || "no email on file"}
                  available={!!txn.contacts?.escrow?.email}
                  onClick={() => draftEmailToEscrow(txn)}
                />
                <DraftEmailButton
                  label="Lender"
                  hint={txn.contacts?.lender?.email || "no email on file"}
                  available={!!txn.contacts?.lender?.email}
                  onClick={() => draftEmailToLender(txn)}
                />
                <DraftEmailButton
                  label={txn.type === "listing" ? "Your Seller" : "Your Buyer"}
                  hint={getPrimaryContact(txn, txn.type === "listing" ? "seller" : "buyer").email || "no email on file"}
                  available={!!getPrimaryContact(txn, txn.type === "listing" ? "seller" : "buyer").email}
                  onClick={() => draftEmailToClient(txn)}
                />
              </div>
            </div>
          </div>

          {/* Included items */}
          {txn.includedItems && (
            <div style={{ marginTop: 28 }}>
              <div style={styles.formSectionTitle}>
                <Package size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Included
              </div>
              <div style={styles.includedBlock}>{txn.includedItems}</div>
            </div>
          )}

          {/* Notes */}
          {txn.notes && (
            <div style={{ marginTop: 28 }}>
              <div style={styles.formSectionTitle}>
                <FileText size={11} style={{ marginRight: 6, verticalAlign: -1 }} /> Notes
              </div>
              <div style={styles.notesBlock}>{txn.notes}</div>
            </div>
          )}
        </div>

        <div style={styles.modalFooter}>
          <button onClick={onDelete} style={{ ...styles.btn, ...styles.btnDanger }}>
            <Trash2 size={14} /> Delete
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={() => printTransaction(txn)} style={{ ...styles.btn, ...styles.btnGhost }}>
            🖨 Print
          </button>
          <button onClick={() => setShowShare(true)} style={{ ...styles.btn, ...styles.btnGhost }}>
            <FileText size={14} /> Share
          </button>
          <button onClick={() => downloadICS(txn)} style={{ ...styles.btn, ...styles.btnGhost }}>
            <Download size={14} /> Calendar
          </button>
          <button onClick={onEdit} style={{ ...styles.btn, ...styles.btnPrimary }}>
            <Edit3 size={14} /> Edit
          </button>
        </div>
      </div>
      {showShare && <ShareModal txn={txn} onClose={() => setShowShare(false)} />}
    </div>
  );
}

function Fact({ icon: Icon, label, value }) {
  return (
    <div style={styles.fact}>
      <div style={styles.factLabel}>{Icon && <Icon size={12} />} {label}</div>
      <div style={styles.factValue}>{value}</div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// SHARE MODAL — formatted text + print/PDF for sending to co-broker
// ════════════════════════════════════════════════════════════════════════════
function formatSummaryText(txn) {
  const lines = [];
  const push = (s) => lines.push(s);
  const pushIf = (cond, s) => { if (cond) push(s); };

  push("PROPERTY DETAILS");
  pushIf(txn.address, `Address: ${txn.address}${txn.city ? `, ${txn.city}` : ""}${txn.state ? `, ${txn.state}` : ""}${txn.zip ? ` ${txn.zip}` : ""}`);
  pushIf(txn.sellerName, `Seller: ${txn.sellerName}`);
  pushIf(txn.buyerName,  `Buyer: ${txn.buyerName}`);
  push("");

  push("CONTRACT TERMS & TIMELINES");
  pushIf(txn.listPrice && txn.type === "listing", `List Price: ${fmtMoney(txn.listPrice)}`);
  pushIf(txn.price,        `Purchase Price: ${fmtMoney(txn.price)}`);
  pushIf(txn.contractDate, `Mutual Acceptance: ${fmtDate(txn.contractDate)}`);
  pushIf(txn.earnestMoney, `Earnest Money: ${fmtMoney(txn.earnestMoney)}`);
  pushIf(txn.closingDate,  `Closing Date: ${fmtDate(txn.closingDate)}`);
  pushIf(txn.commission && !txn.listingCommission && !txn.buyingCommission, `Commission: ${txn.commission}%`);
  pushIf(txn.listingCommission, `Listing Side Commission: ${txn.listingCommission}%`);
  pushIf(txn.buyingCommission, `Buying Side Commission: ${txn.buyingCommission}%`);
  pushIf(txn.downPayment,  `Down Payment: ${fmtMoney(txn.downPayment)}`);
  pushIf(txn.financing,    `Financing: ${txn.financing}`);
  pushIf(txn.closingCosts, `Closing Costs: ${fmtMoney(txn.closingCosts)}`);
  push("");

  // Milestones with dates
  const datedMilestones = txn.milestones.filter(m => m.date);
  if (datedMilestones.length) {
    push("TIMELINE");
    datedMilestones.forEach(m => {
      const check = m.complete ? "✓" : "○";
      const note = m.notes ? ` — ${m.notes}` : "";
      push(`${check} ${m.label}: ${fmtDate(m.date)}${note}`);
    });
    push("");
  }

  pushIf(txn.includedItems, `INCLUDED ITEMS\n${txn.includedItems}`);
  pushIf(txn.includedItems, "");

  // Contacts
  const hasContacts = CONTACT_ROLES.some(r => txn.contacts[r.key].name);
  if (hasContacts) {
    push("CONTACT INFORMATION");
    CONTACT_ROLES.forEach(role => {
      const c = txn.contacts[role.key];
      if (!c.name) return;
      const company = c.company ? `, ${c.company}` : "";
      const phone = c.phone ? ` ${c.phone}` : "";
      const email = c.email ? ` | ${c.email}` : "";
      push(`${role.label}: ${c.name}${company}${phone}${email}`);
    });
    push("");
  }

  if (txn.notes) { push("NOTES"); push(txn.notes); }

  return lines.join("\n").trim();
}

function ShareModal({ txn, onClose }) {
  const [copied, setCopied] = useState(false);
  const text = formatSummaryText(txn);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (e) {
      // Fallback: select the textarea
      const ta = document.getElementById("share-summary-text");
      if (ta) { ta.select(); document.execCommand("copy"); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    }
  };

  const print = () => {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w) { alert("Pop-up blocked — allow pop-ups for this page to print."); return; }
    const safe = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    w.document.write(`<!doctype html><html><head><title>${safe(txn.address || "Transaction")}</title>
      <style>
        body { font-family: Georgia, 'Times New Roman', serif; max-width: 720px; margin: 40px auto; padding: 0 40px; color: #1a2c47; line-height: 1.5; }
        h1 { font-size: 22px; margin: 0 0 4px 0; }
        h2 { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7585; font-weight: 700; margin-top: 28px; margin-bottom: 10px; border-bottom: 1px solid #d3d7df; padding-bottom: 4px; }
        .meta { color: #6b7585; font-size: 13px; margin-bottom: 16px; }
        .row { padding: 4px 0; font-size: 14px; }
        .row b { display: inline-block; min-width: 160px; color: #6b7585; font-weight: 500; }
        pre { font-family: inherit; white-space: pre-wrap; font-size: 14px; }
        @media print { body { margin: 0; padding: 0 20px; } }
      </style></head><body>
      <h1>${safe(txn.address || "Transaction")}</h1>
      <div class="meta">${safe([txn.city, txn.state, txn.zip].filter(Boolean).join(", "))}
        — ${txn.type === "listing" ? "Listing" : "Buyer Transaction"}</div>
      <pre>${safe(text)}</pre>
      <script>window.onload = function() { window.print(); };</script>
      </body></html>`);
    w.document.close();
  };

  return (
    <div style={{ ...styles.modalBackdrop, zIndex: 200 }} onClick={onClose}>
      <div style={{ ...styles.modal, maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <div>
            <div style={styles.eyebrow}>Share Summary</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: 22, color: "var(--ink)" }}>Send to co-broker</div>
          </div>
          <button onClick={onClose} style={styles.iconBtn}><X size={18} /></button>
        </div>
        <div style={styles.modalBody}>
          <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: "0 0 14px 0", lineHeight: 1.5 }}>
            Copy this clean summary into an email/text, or print it as a PDF.
            Note: this is a one-way share — your co-broker won't be able to edit it back into the app.
            For live collaboration, the app would need to be deployed with a shared database.
          </p>
          <textarea id="share-summary-text" value={text} readOnly
            style={{ ...styles.input, width: "100%", minHeight: 380, fontFamily: "var(--font-body)", fontSize: 13, lineHeight: 1.5, resize: "vertical" }} />
        </div>
        <div style={styles.modalFooter}>
          <div style={{ flex: 1, color: copied ? "var(--accent)" : "var(--ink-soft)", fontSize: 13, transition: "color 0.2s" }}>
            {copied ? "✓ Copied to clipboard" : ""}
          </div>
          <button onClick={print} style={{ ...styles.btn, ...styles.btnGhost }}>
            <FileText size={14} /> Print / PDF
          </button>
          <button onClick={copy} style={{ ...styles.btn, ...styles.btnPrimary }}>
            <Download size={14} /> Copy Text
          </button>
        </div>
      </div>
    </div>
  );
}

// Suggested contact roles — users can also type their own value.
const CONTACT_ROLE_SUGGESTIONS = [
  "Primary",
  "Spouse",
  "Personal Representative",
  "Heir",
  "Power of Attorney",
  "Trustee",
  "Executor",
  "Attorney",
  "Agent",
];

// The unified contacts list for a Seller or Buyer. Each contact has
// { id, role, name, email, phone }. All optional, all editable.
function ContactsList({ contacts, onChange, side }) {
  const list = Array.isArray(contacts) ? contacts : [];
  const listId = `contact-roles-${side || "x"}`;

  function addOne() {
    onChange([...list, { id: newId(), role: "", name: "", email: "", phone: "" }]);
  }
  function updateOne(idx, field, value) {
    const next = list.slice();
    next[idx] = { ...next[idx], [field]: value };
    onChange(next);
  }
  function removeOne(idx) {
    onChange(list.filter((_, i) => i !== idx));
  }

  return (
    <div style={{ gridColumn: "1 / -1", marginTop: 4 }}>
      {list.map((c, idx) => (
        <div key={c.id || idx} style={{
          marginBottom: 8,
          padding: "12px 14px",
          background: "var(--paper-soft)",
          border: "1px solid var(--ink-line)",
          borderRadius: 8,
        }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{
              fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em",
              color: "var(--accent)", fontWeight: 600,
            }}>
              Contact #{idx + 1}
            </div>
            <button type="button" onClick={() => removeOne(idx)}
              style={{
                background: "transparent", border: "none",
                color: "var(--ink-soft)", fontSize: 11,
                cursor: "pointer", padding: "2px 6px", borderRadius: 4,
                fontFamily: "inherit",
              }}>
              × Remove
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Role</div>
              <input type="text" list={listId} value={c.role || ""}
                     onChange={(e) => updateOne(idx, "role", e.target.value)}
                     style={styles.input} placeholder="e.g. Personal Rep, Spouse, Heir..." />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Name</div>
              <input type="text" value={c.name || ""}
                     onChange={(e) => updateOne(idx, "name", e.target.value)}
                     style={styles.input} placeholder="Full name" />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Email</div>
              <input type="email" value={c.email || ""}
                     onChange={(e) => updateOne(idx, "email", e.target.value)}
                     style={styles.input} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Phone</div>
              <input type="tel" value={c.phone || ""}
                     onChange={(e) => updateOne(idx, "phone", e.target.value)}
                     style={styles.input} />
            </div>
          </div>
        </div>
      ))}
      <datalist id={listId}>
        {CONTACT_ROLE_SUGGESTIONS.map(r => <option key={r} value={r} />)}
      </datalist>
      <button type="button" onClick={addOne}
        style={{
          display: "inline-flex", alignItems: "center", gap: 6,
          padding: "8px 14px",
          background: "transparent",
          border: "1px dashed var(--ink-line)",
          borderRadius: 6,
          fontSize: 13, color: "var(--ink-soft)",
          cursor: "pointer", fontFamily: "inherit",
        }}>
        + Add contact
      </button>
    </div>
  );
}

// Legacy block kept behind the new name so any missed callers error loudly
// at runtime rather than silently showing old UI.
function RepresentativeBlock({ repRole, repName, onRoleChange, onNameChange, onRemove }) {
  const hasRep = !!(repRole || repName);
  if (!hasRep) {
    return (
      <div style={{ gridColumn: "1 / -1", marginTop: 4 }}>
        <button
          type="button"
          onClick={() => onRoleChange("Personal Representative")}
          style={{
            display: "inline-flex", alignItems: "center", gap: 6,
            padding: "6px 12px",
            background: "transparent",
            border: "1px dashed var(--ink-line)",
            borderRadius: 6,
            fontSize: 12, color: "var(--ink-soft)",
            cursor: "pointer", fontFamily: "inherit",
          }}>
          + Add representative
        </button>
      </div>
    );
  }
  return (
    <div style={{
      gridColumn: "1 / -1",
      marginTop: 4,
      padding: "12px 14px",
      background: "var(--paper-soft)",
      border: "1px solid var(--ink-line)",
      borderRadius: 8,
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <div style={{
          fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em",
          color: "var(--accent)", fontWeight: 600,
        }}>
          Representative
        </div>
        <button
          type="button"
          onClick={onRemove}
          style={{
            background: "transparent", border: "none",
            color: "var(--ink-soft)", fontSize: 11,
            cursor: "pointer", padding: "2px 6px", borderRadius: 4,
            fontFamily: "inherit",
          }}>
          × Remove
        </button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Role</div>
          <select value={repRole} onChange={(e) => onRoleChange(e.target.value)} style={styles.input}>
            {REP_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Name</div>
          <input
            type="text"
            value={repName}
            onChange={(e) => onNameChange(e.target.value)}
            style={styles.input}
            placeholder="e.g. Jane Peterson"
          />
        </div>
      </div>
    </div>
  );
}

// Edit-form block for N additional seller/buyer contacts (co-owners, spouses
// with different info, siblings sharing an estate, LLC members, etc.). Each
// entry has its own Name/Email/Phone + remove button, plus an "+ Add another
// contact" button at the bottom to append a new empty entry.
function AdditionalContactsBlock({ contacts, onChange }) {
  const list = Array.isArray(contacts) ? contacts : [];

  function addOne() {
    onChange([...list, { id: newId(), name: "", email: "", phone: "" }]);
  }
  function updateOne(idx, field, value) {
    const next = list.slice();
    next[idx] = { ...next[idx], [field]: value };
    onChange(next);
  }
  function removeOne(idx) {
    onChange(list.filter((_, i) => i !== idx));
  }

  return (
    <div style={{ gridColumn: "1 / -1", marginTop: 4 }}>
      {list.map((c, idx) => (
        <div key={c.id || idx} style={{
          marginBottom: 8,
          padding: "12px 14px",
          background: "var(--paper-soft)",
          border: "1px solid var(--ink-line)",
          borderRadius: 8,
        }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{
              fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em",
              color: "var(--accent)", fontWeight: 600,
            }}>
              Additional Contact {list.length > 1 ? `#${idx + 2}` : ""}
            </div>
            <button
              type="button"
              onClick={() => removeOne(idx)}
              style={{
                background: "transparent", border: "none",
                color: "var(--ink-soft)", fontSize: 11,
                cursor: "pointer", padding: "2px 6px", borderRadius: 4,
                fontFamily: "inherit",
              }}>
              × Remove
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, gridColumn: "1 / -1" }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Name</div>
              <input type="text" value={c.name || ""} onChange={(e) => updateOne(idx, "name", e.target.value)}
                     style={styles.input} placeholder="e.g. Angela Nylund" />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Email</div>
              <input type="email" value={c.email || ""} onChange={(e) => updateOne(idx, "email", e.target.value)}
                     style={styles.input} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 }}>Phone</div>
              <input type="tel" value={c.phone || ""} onChange={(e) => updateOne(idx, "phone", e.target.value)}
                     style={styles.input} />
            </div>
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={addOne}
        style={{
          display: "inline-flex", alignItems: "center", gap: 6,
          padding: "6px 12px",
          background: "transparent",
          border: "1px dashed var(--ink-line)",
          borderRadius: 6,
          fontSize: 12, color: "var(--ink-soft)",
          cursor: "pointer", fontFamily: "inherit",
        }}>
        + Add another contact
      </button>
    </div>
  );
}

function PartyCard({ label, name, contactsList }) {
  const list = Array.isArray(contactsList) ? contactsList.filter(c => c && (c.name || c.email || c.phone || c.role)) : [];
  if (!name && list.length === 0) return null;
  return (
    <div style={styles.partyCard}>
      <div style={styles.partyLabel}>{label}</div>
      <div style={styles.partyName}>{name || "—"}</div>
      {list.map((c, i) => (
        <div key={c.id || i} style={{
          marginTop: 8, paddingTop: 8,
          borderTop: "1px dashed var(--ink-line)",
        }}>
          {c.role && (
            <div style={{
              fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em",
              color: "var(--accent)", fontWeight: 600, marginBottom: 2,
            }}>
              {c.role}
            </div>
          )}
          {c.name && (
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)", marginBottom: 2 }}>
              {c.name}
            </div>
          )}
          <div style={styles.partyContacts}>
            {c.email && <a href={`mailto:${c.email}`} style={styles.partyLink}><Mail size={12} /> {c.email}</a>}
            {c.phone && <a href={`tel:${c.phone}`} style={styles.partyLink}><Phone size={12} /> {c.phone}</a>}
          </div>
        </div>
      ))}
    </div>
  );
}

function ContactCard({ role, contact }) {
  const Icon = role.icon;
  return (
    <div style={styles.contactCard}>
      <div style={styles.contactHeader}>
        <Icon size={14} style={{ color: "var(--accent)" }} />
        <span style={styles.contactRoleLabel}>{role.label}</span>
      </div>
      <div style={styles.contactName}>{contact.name}</div>
      {contact.company && <div style={styles.contactCompany}>{contact.company}</div>}
      <div style={styles.contactLinks}>
        {contact.phone && (
          <a href={`tel:${contact.phone}`} style={styles.contactLink}>
            <Phone size={12} /> {contact.phone}
          </a>
        )}
        {contact.email && (
          <a href={`mailto:${contact.email}`} style={styles.contactLink}>
            <Mail size={12} /> {contact.email}
          </a>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// STYLES
// ════════════════════════════════════════════════════════════════════════════
function Style() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Manrope:wght@300;400;500;600;700&display=swap');

      :root {
        --paper: #f5f6f8;
        --paper-soft: #eaecf0;
        --ink: #1a2c47;
        --ink-soft: #6b7585;
        --ink-line: #d3d7df;
        --accent: #c4602f;
        --accent-soft: #e0a98c;
        --font-display: 'Fraunces', Georgia, serif;
        --font-body: 'Manrope', system-ui, sans-serif;
      }

      * { box-sizing: border-box; }
      body, html { margin: 0; padding: 0; background: var(--paper); }
      button { font-family: var(--font-body); cursor: pointer; }
      input, select, textarea { font-family: var(--font-body); }
      input:focus, select:focus, textarea:focus {
        outline: none; border-color: var(--ink) !important;
      }
      a { color: var(--ink); }

      button[data-card]:hover {
        transform: translateY(-2px);
        border-color: var(--ink) !important;
        box-shadow: 0 8px 24px -8px rgba(29, 26, 22, 0.15);
      }

      ::-webkit-scrollbar { width: 10px; height: 10px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: var(--ink-line); border-radius: 10px; }
      ::-webkit-scrollbar-thumb:hover { background: var(--ink-soft); }

      @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
      @keyframes slideUp { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }
      @keyframes spin { to { transform: rotate(360deg); } }
      .spin { animation: spin 1s linear infinite; }

      button[data-urgent]:hover {
        background: rgba(255, 255, 255, 0.15) !important;
        transform: translateY(-1px);
      }

      /* Home base link tiles + recent rows */
      a[href][target="_blank"]:hover {
        transform: translateY(-2px);
        border-color: var(--ink) !important;
        box-shadow: 0 6px 18px -6px rgba(29, 26, 22, 0.18);
      }

      /* Responsive: stack home grid on smaller screens */
      @media (max-width: 900px) {
        .home-grid { grid-template-columns: 1fr !important; }
        .widget-grid { grid-template-columns: 1fr !important; }
      }
      @media (max-width: 720px) {
        .todos-row { grid-template-columns: 1fr !important; }
      }

      /* ═══════════════════════════════════════════════════════════════════
         MOBILE (phone) — makes everything less cramped
         ═══════════════════════════════════════════════════════════════════ */
      @media (max-width: 768px) {
        /* Base font size — bigger and more readable */
        html, body { font-size: 15px; }

        /* Prevent iOS auto-zoom on input focus.
           iOS zooms whenever an input has font-size < 16px. Setting all
           inputs to 16px keeps the layout stable when tapping fields. */
        input, select, textarea { font-size: 16px !important; }

        /* Bigger touch targets on all buttons */
        button { min-height: 40px; padding: 10px 14px; }
        /* Except tiny icon buttons in headers */
        button[title*="Remove"], button[title*="Delete"],
        button[title*="Rename"], button[title*="Move"],
        button[title*="Set reminder"] { min-height: 32px; padding: 6px; }

        /* Give forms more breathing room */
        input, select, textarea { padding: 12px !important; }

        /* Modals: use more of the screen and less margin */
        [role="dialog"], .modal { max-width: 100vw !important; margin: 0 !important; }

        /* Prevent horizontal scroll from too-wide content */
        body { overflow-x: hidden; }

        /* Give more padding around main content */
        main { padding: 16px !important; }

        /* Text on cards a bit larger */
        .card, [data-card] { font-size: 15px; }
      }

      /* Extra-small phones (like iPhone SE / mini) */
      @media (max-width: 380px) {
        html, body { font-size: 14px; }
      }

      /* Add-widget card hover */
      button[data-add-widget]:hover {
        border-color: var(--ink) !important;
        background: var(--paper-soft) !important;
        transform: translateY(-1px);
      }

      /* FAB hover */
      .fab-button:hover { transform: scale(1.05); }

      /* FAB menu items + search results hover */
      button[style*="searchResult"]:hover,
      button[style*="fabMenuItem"]:hover {
        background: var(--paper-soft) !important;
      }
    `}</style>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// CLIENT PORTAL VIEW — public read-only page for clients
// ════════════════════════════════════════════════════════════════════════════
function ClientPortalView({ token }) {
  const [state, setState] = useState({ loading: true, error: null, txn: null });

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/portal-fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = await res.json();
        if (!res.ok) {
          setState({ loading: false, error: data.error || `Couldn't load portal (${res.status})`, txn: null });
          return;
        }
        setState({ loading: false, error: null, txn: data.transaction });
      } catch (e) {
        setState({ loading: false, error: e.message || "Network error", txn: null });
      }
    })();
  }, [token]);

  const wrap = {
    minHeight: "100vh",
    background: "#f5f6f8",
    color: "#1a2c47",
    fontFamily: "var(--font-body), system-ui, sans-serif",
    padding: "40px 20px",
  };
  const card = {
    maxWidth: 760,
    margin: "0 auto",
    background: "#fff",
    border: "1px solid #d3d7df",
    borderRadius: 16,
    overflow: "hidden",
  };

  if (state.loading) {
    return (
      <div style={wrap}>
        <div style={{ ...card, padding: 40, textAlign: "center", color: "#6b7585" }}>
          Loading your transaction…
        </div>
      </div>
    );
  }

  if (state.error) {
    return (
      <div style={wrap}>
        <div style={{ ...card, padding: 40, textAlign: "center" }}>
          <div style={{ fontFamily: "var(--font-display), Georgia, serif", fontSize: 22, marginBottom: 8 }}>
            Link not active
          </div>
          <div style={{ color: "#6b7585", fontSize: 14 }}>{state.error}</div>
          <div style={{ color: "#6b7585", fontSize: 13, marginTop: 16 }}>
            Please contact your broker for an updated link.
          </div>
        </div>
      </div>
    );
  }

  const txn = state.txn;
  const portal = txn.clientPortal || {};
  // Preserve the original milestone order from the transaction — that
  // matches the order in the broker's "visible to client" checklist, so
  // clients see them in a predictable order (not shuffled by dates).
  const sortedMs = txn.milestones || [];
  const docs = txn.documents || [];

  return (
    <div style={wrap}>
      <div style={card}>
        {/* Header */}
        <div style={{ padding: "28px 32px 20px", borderBottom: "1px solid #d3d7df", background: "#1a2c47", color: "#f5f6f8" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.12em", color: "#a8b4c4", marginBottom: 8 }}>
            Transaction Portal · The Jesse Cope Team
          </div>
          <div style={{ fontFamily: "var(--font-display), Georgia, serif", fontSize: 26, lineHeight: 1.2 }}>
            {txn.address || "Your Transaction"}
          </div>
          <div style={{ fontSize: 14, color: "#a8b4c4", marginTop: 4 }}>
            {[txn.city, txn.state, txn.zip].filter(Boolean).join(", ") || ""}
          </div>
        </div>

        {/* Status */}
        <div style={{ padding: "20px 32px", borderBottom: "1px solid #d3d7df", background: "#eaecf0" }}>
          <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", marginBottom: 4 }}>Status</div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                {(txn.status || "active").replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase())}
              </div>
            </div>
            {txn.closingDate && (
              <div>
                <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", marginBottom: 4 }}>Closing Date</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  {new Date(txn.closingDate + "T00:00:00").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                </div>
              </div>
            )}
            {txn.price && portal.showFinancials !== false && (
              <div>
                <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", marginBottom: 4 }}>Price</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  ${Number(txn.price).toLocaleString()}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Notes from broker */}
        {portal.clientNotes && (
          <div style={{ padding: "20px 32px", borderBottom: "1px solid #d3d7df" }}>
            <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", fontWeight: 600, marginBottom: 10 }}>
              Notes from your Broker
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
              {portal.clientNotes}
            </div>
          </div>
        )}

        {/* Timeline */}
        {sortedMs.length > 0 && (
          <div style={{ padding: "20px 32px", borderBottom: "1px solid #d3d7df" }}>
            <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", fontWeight: 600, marginBottom: 12 }}>
              Timeline
            </div>
            {sortedMs.map(m => (
              <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0", borderBottom: "1px solid #eaecf0" }}>
                <div style={{
                  width: 12, height: 12, borderRadius: "50%",
                  background: m.complete ? "#7b9a5a" : "#d3d7df",
                  flexShrink: 0,
                }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: m.complete ? 400 : 500, color: m.complete ? "#6b7585" : "#1a2c47", textDecoration: m.complete ? "line-through" : "none" }}>
                    {m.label}
                  </div>
                </div>
                {m.date && (
                  <div style={{ fontSize: 12, color: "#6b7585" }}>
                    {new Date(m.date + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Documents */}
        {docs.length > 0 && (
          <div style={{ padding: "20px 32px", borderBottom: "1px solid #d3d7df" }}>
            <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", fontWeight: 600, marginBottom: 12 }}>
              Documents
            </div>
            {docs.map(doc => (
              <div key={doc.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: "1px solid #eaecf0" }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{doc.name}</div>
                  <div style={{ fontSize: 11, color: "#6b7585" }}>
                    {doc.size ? `${(doc.size / 1024).toFixed(0)} KB` : ""}
                  </div>
                </div>
                {doc.downloadUrl ? (
                  <a href={doc.downloadUrl} target="_blank" rel="noopener noreferrer"
                    style={{ fontSize: 12, color: "#c4602f", textDecoration: "none", padding: "6px 12px", border: "1px solid #c4602f", borderRadius: 6 }}>
                    Download
                  </a>
                ) : (
                  <div style={{ fontSize: 11, color: "#6b7585", fontStyle: "italic" }}>Unavailable</div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ─── Contacts ─────────────────────────────────────────────────
            Show contacts relevant to the client: their broker (Jesse's team),
            the other broker, escrow officer, and lender. Only shows contacts
            that actually have a name. */}
        {(() => {
          const contacts = txn.contacts || {};
          const buildContactList = () => {
            // For a listing transaction, the client is the SELLER, so their broker
            // is the listing broker. For a buyer transaction, they're the BUYER,
            // so their broker is the selling broker.
            const isListing = txn.type === "listing";
            const yourBrokerKey = isListing ? "listingBroker" : "sellingBroker";
            const otherBrokerKey = isListing ? "sellingBroker" : "listingBroker";
            return [
              { label: "Your Broker", contact: contacts[yourBrokerKey] },
              { label: "Director of Operations", contact: contacts.directorOfOps },
              { label: isListing ? "Buyer's Broker" : "Seller's Broker", contact: contacts[otherBrokerKey] },
              { label: "Escrow Officer", contact: contacts.escrow },
              { label: "Lender", contact: contacts.lender },
            ].filter(c => c.contact && c.contact.name && c.contact.name.trim());
          };
          const contactList = buildContactList();
          if (contactList.length === 0) return null;
          return (
            <div style={{ padding: "20px 32px", borderBottom: "1px solid #d3d7df" }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "#6b7585", fontWeight: 600, marginBottom: 12 }}>
                Your Team
              </div>
              {contactList.map((c, i) => (
                <div key={i} style={{ padding: "10px 0", borderBottom: i < contactList.length - 1 ? "1px solid #eaecf0" : "none" }}>
                  <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "#8b96a5", fontWeight: 600, marginBottom: 4 }}>
                    {c.label}
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: "#1a2c47" }}>
                    {c.contact.name}
                  </div>
                  {c.contact.company && (
                    <div style={{ fontSize: 12, color: "#6b7585", marginTop: 2 }}>{c.contact.company}</div>
                  )}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 6 }}>
                    {c.contact.phone && (
                      <a href={`tel:${c.contact.phone}`} style={{ fontSize: 12, color: "#c4602f", textDecoration: "none" }}>
                        📞 {c.contact.phone}
                      </a>
                    )}
                    {c.contact.email && (
                      <a href={`mailto:${c.contact.email}`} style={{ fontSize: 12, color: "#c4602f", textDecoration: "none" }}>
                        ✉ {c.contact.email}
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          );
        })()}

        {/* Contact footer */}
        <div style={{ padding: "20px 32px", background: "#eaecf0", textAlign: "center", fontSize: 12, color: "#6b7585" }}>
          Questions? Contact The Jesse Cope Team · RE/MAX Premier Group
          <br />
          842 Washington Way, Suite 150, Longview, WA 98632
        </div>
      </div>
      <div style={{ textAlign: "center", color: "#6b7585", fontSize: 11, marginTop: 16 }}>
        This is a secure read-only view. Bookmark this page to revisit.
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// SOCIAL MEDIA TAB — generate on-brand Facebook/Instagram posts
// Calls the /api/social-generate serverless function
// ════════════════════════════════════════════════════════════════════════════
const SOCIAL_POST_TYPES = [
  { value: "surprise", label: "🎲 Surprise me (best pick today)" },
  { value: "lifestyle", label: "🏔️ Local lifestyle" },
  { value: "first_time_buyer", label: "🔑 First-time buyer" },
  { value: "myth_buster", label: "💥 Myth-buster" },
  { value: "seasonal_tip", label: "🔨 Seasonal home tip" },
  { value: "engagement", label: "💬 Engagement question" },
  { value: "just_listed_teaser", label: "👀 Just-listed teaser" },
];

function socialFileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(new Error("Could not read file"));
    r.readAsDataURL(file);
  });
}

// Phase D: Renders a branded version of a listing photo using HTML Canvas.
// Backend sends overlay instructions (template, label, subtitle, source URL);
// this component downloads the photo, draws the overlay with proper fonts,
// and provides a Download button. All rendering happens in the user's
// browser so fonts always work.
// RE/MAX cream wordmark + balloon logo embedded as base64 so it's always
// available for the Canvas overlay (no external loading, no CORS issues).
// Original: Logo Design Files/RGB_Logos_Digital ONLY/Primary_Logo/REMAX_logo_RGB_cream.png
// Resized to 600px wide to keep bundle size reasonable.
const REMAX_LOGO_DATA_URL = "data:image/png;base64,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";
const JESSE_HEADSHOT_DATA_URL = "data:image/jpeg;base64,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";

// ─────────────────────────────────────────────────────────────────────────
// Three Canvas style renderers for the branded graphic.
// Called by BrandedOverlayGraphic below. One is picked at random per render.
// ─────────────────────────────────────────────────────────────────────────

// STYLE 1 — "Clean Classic": badge top-left, photo, red stripe, white info
// section with address + specs, navy footer with logo + team contact.
// STYLE — "Client Testimonial": elegant quote card. 1200x1200 square. Cream
// background, red stripe at top with "CLIENT TESTIMONIAL" label, big serif
// opening quote mark, the quote text centered in italic serif, five red
// stars, attribution ("— The Jones Family"), optional circular client avatar
// below, and navy footer with logo + team contact.
function renderTestimonialStyle(canvas, payload) {
  const { logoImg, headshotImg, colors, quote, attribution, avatarImg, label } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const W = 1200;
  const H = 1200;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // Cream background
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, W, H);

  // Red stripe at top with label
  const stripeH = 56;
  ctx.fillStyle = RED;
  ctx.fillRect(0, 0, W, stripeH);
  ctx.fillStyle = WHITE;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `900 22px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText(label || "CLIENT TESTIMONIAL", W / 2, stripeH / 2);

  // Big opening quotation mark
  ctx.fillStyle = RED;
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  ctx.font = `900 180px Georgia, 'Times New Roman', serif`;
  ctx.fillText("“", W / 2, stripeH + 20);

  // Wrap quote text
  const quoteMaxW = W - 160;
  const wrapAt = (fontPx) => {
    ctx.font = `italic 500 ${fontPx}px Georgia, 'Times New Roman', serif`;
    const words = (quote || "").split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > quoteMaxW && line) {
        lines.push(line); line = w;
      } else { line = test; }
    }
    if (line) lines.push(line);
    return lines;
  };
  let fontPx = 44;
  let lines = wrapAt(fontPx);
  while (lines.length > 7 && fontPx > 26) {
    fontPx -= 2;
    lines = wrapAt(fontPx);
  }

  // Draw the quote lines, centered
  ctx.fillStyle = NAVY;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `italic 500 ${fontPx}px Georgia, 'Times New Roman', serif`;
  const quoteStart = stripeH + 240;
  const lineH = fontPx * 1.35;
  lines.forEach((l, i) => {
    ctx.fillText(l, W / 2, quoteStart + i * lineH);
  });
  const quoteEndY = quoteStart + (lines.length - 1) * lineH + lineH / 2;

  // Red stars (★★★★★)
  ctx.fillStyle = RED;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `56px Arial, 'Helvetica Neue', sans-serif`;
  ctx.fillText("★ ★ ★ ★ ★", W / 2, quoteEndY + 60);

  // Attribution
  ctx.fillStyle = NAVY;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `800 32px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText(`— ${(attribution || "Happy Client").toUpperCase()}`, W / 2, quoteEndY + 130);

  // Avatar (optional) — circular with red ring
  if (avatarImg && avatarImg.naturalWidth > 0) {
    const avatarR = 70;
    const avatarCX = W / 2;
    const avatarCY = quoteEndY + 240;
    ctx.save();
    ctx.beginPath();
    ctx.arc(avatarCX, avatarCY, avatarR, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    const srcRatio = avatarImg.naturalWidth / avatarImg.naturalHeight;
    let sx = 0, sy = 0, sw = avatarImg.naturalWidth, sh = avatarImg.naturalHeight;
    if (srcRatio > 1) {
      sw = sh;
      sx = (avatarImg.naturalWidth - sw) / 2;
    } else {
      sh = sw;
      sy = (avatarImg.naturalHeight - sh) / 2;
    }
    ctx.drawImage(avatarImg, sx, sy, sw, sh,
                  avatarCX - avatarR, avatarCY - avatarR, avatarR * 2, avatarR * 2);
    ctx.restore();
    ctx.strokeStyle = RED;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(avatarCX, avatarCY, avatarR, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Navy footer with logo + team
  const footerH = 150;
  const footerY = H - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, W, footerH);
  const fpadX = 40;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.5);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
  }
  const hrT = Math.round(footerH * 0.4);
  const hCXT = W - fpadX - hrT;
  const hCYT = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCXT, hCYT, hrT, CREAM);
  const textRightEdgeT = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCXT - hrT - Math.round(footerH * 0.15)
    : W - fpadX;
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 32px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdgeT, footerY + footerH * 0.37);
  ctx.font = `500 24px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdgeT, footerY + footerH * 0.72);
}

// STYLE — "Instagram Story (9:16)": vertical 1080x1920 variant designed for
// Stories and Reels covers. Photo takes the top 55%, red stripe, cream info
// block in the middle with the address, and a tall navy footer with centered
// logo + team contact. Rendered automatically alongside single-listing and
// uploaded-photo graphics so Jesse gets both a feed version and a story
// version in one go.
function renderStoryStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const W = 1080;
  const H = 1920;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // Cream background
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, W, H);

  // ─── Photo (top 55% ≈ 1056px) ───
  const photoH = 1056;
  const srcRatio = img.naturalWidth / img.naturalHeight;
  const cellRatio = W / photoH;
  let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
  if (srcRatio > cellRatio) {
    sw = img.naturalHeight * cellRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / cellRatio;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, photoH);

  // ─── Badge top-right of photo (red block with label + subtitle) ───
  if (label) {
    const bFont = 42;
    const sFont = 30;
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lW = ctx.measureText(label).width;
    let sW_ = 0;
    if (subtitle) { ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`; sW_ = ctx.measureText(subtitle).width; }
    const bPadX = 28;
    const bPadY = 16;
    const bW = Math.max(lW, sW_) + bPadX * 2;
    const bH = bFont + (subtitle ? sFont + 10 : 0) + bPadY * 2;
    const margin = 40;
    const bX = W - bW - margin;
    const bY = margin;
    ctx.fillStyle = RED;
    ctx.fillRect(bX, bY, bW, bH);
    ctx.fillStyle = WHITE;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lY = subtitle ? bY + bPadY + bFont * 0.55 : bY + bH / 2;
    ctx.fillText(label, bX + bW / 2, lY);
    if (subtitle) {
      ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(subtitle, bX + bW / 2, lY + bFont * 0.75);
    }
  }

  // Red stripe
  ctx.fillStyle = RED;
  ctx.fillRect(0, photoH, W, 12);

  // ─── Middle cream block: address + specs ───
  const midY = photoH + 12;
  const midH = 420;
  if (addrLine || specLine) {
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if (addrLine && specLine) {
      ctx.fillStyle = NAVY;
      let addrFont = 72;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      while (ctx.measureText(addrLine).width > W - 80 && addrFont > 36) {
        addrFont -= 4;
        ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      }
      ctx.fillText(addrLine, W / 2, midY + midH * 0.4);
      ctx.fillStyle = "#4A453D";
      ctx.font = `600 42px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, W / 2, midY + midH * 0.72);
    } else if (addrLine) {
      ctx.fillStyle = NAVY;
      let addrFont = 68;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      while (ctx.measureText(addrLine).width > W - 80 && addrFont > 36) {
        addrFont -= 4;
        ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      }
      ctx.fillText(addrLine, W / 2, midY + midH / 2);
    } else if (specLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `600 48px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, W / 2, midY + midH / 2);
    }
  }

  // ─── Bottom navy footer ───
  const footerY = midY + midH;
  const footerH = H - footerY;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, W, footerH);

  // Logo on left + Jesse's headshot circle on right, both near the top of footer
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = 100;
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    const bothRow = headshotImg && headshotImg.naturalWidth > 0;
    const logoX = bothRow ? (W / 2) - logoW - 60 : (W - logoW) / 2;
    ctx.drawImage(logoImg, logoX, footerY + 50, logoW, logoH);
    if (bothRow) {
      drawHeadshotCircle(ctx, headshotImg, (W / 2) + 60, footerY + 50 + logoH / 2, logoH / 2, CREAM);
    }
  } else if (headshotImg && headshotImg.naturalWidth > 0) {
    drawHeadshotCircle(ctx, headshotImg, W / 2, footerY + 100, 60, CREAM);
  }

  ctx.fillStyle = CREAM;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `900 54px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", W / 2, footerY + 220);
  ctx.font = `600 36px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("RE/MAX PREMIER GROUP", W / 2, footerY + 275);
  ctx.font = `500 32px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("360-431-5915  •  jessecope@remax.net", W / 2, footerY + 330);
}

// STYLE — "Uploaded Plain": for a photo Jesse uploaded himself with no
// trigger-word label (team event, celebration, etc.). Just the photo with
// a navy branding footer — no top badge, no listing info.
function renderUploadedPlainStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors } = payload;
  const { NAVY, CREAM } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  const footerH = Math.round(photoH * 0.085);
  canvas.width = photoW;
  canvas.height = photoH + footerH;
  const ctx = canvas.getContext("2d");
  const imgW = canvas.width;
  const imgH = canvas.height;
  ctx.drawImage(img, 0, 0, photoW, photoH);

  // Navy footer: logo left, team text + headshot circle on the right
  const footerY = imgH - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, imgW, footerH);
  const fpadX = Math.round(imgW * 0.025);
  let pgTextEndX = fpadX;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.55);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
    // "PREMIER GROUP" text next to the RE/MAX balloon logo
    const pgFont = Math.round(footerH * 0.19);
    ctx.font = `800 ${pgFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillStyle = CREAM;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("PREMIER GROUP", fpadX + logoW + 12, footerY + footerH / 2);
    pgTextEndX = fpadX + logoW + 12 + ctx.measureText("PREMIER GROUP").width;
  }
  const hr = Math.round(footerH * 0.4);
  const hCX = imgW - fpadX - hr;
  const hCY = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCX, hCY, hr, CREAM);
  const textRightEdge = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCX - hr - Math.round(footerH * 0.15)
    : imgW - fpadX;
  const fFont = Math.round(footerH * 0.26);
  const fsFont = Math.round(fFont * 0.85);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 ${fFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdge, footerY + footerH * 0.37);
  ctx.font = `500 ${fsFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdge, footerY + footerH * 0.72);
}

// Draws a circular, cream-ringed headshot centered at (cx, cy) with the given
// radius. Used in branded graphic footers.
function drawHeadshotCircle(ctx, img, cx, cy, radius, ringColor) {
  if (!img || !img.naturalWidth) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  const r = img.naturalWidth / img.naturalHeight;
  let sw = img.naturalWidth, sh = img.naturalHeight, sx = 0, sy = 0;
  if (r > 1) { sw = sh; sx = (img.naturalWidth - sw) / 2; }
  else { sh = sw; sy = (img.naturalHeight - sh) / 2; }
  ctx.drawImage(img, sx, sy, sw, sh, cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();
  // Ring
  ctx.strokeStyle = ringColor || "#F5F1E8";
  ctx.lineWidth = Math.max(2, Math.round(radius * 0.08));
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
}

function renderCleanStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine, hasInfo } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  const infoH = hasInfo ? Math.round(photoH * 0.11) : 0;
  const stripeH = Math.max(4, Math.round(photoH * 0.006));
  const footerH = Math.round(photoH * 0.085);
  canvas.width = photoW;
  canvas.height = photoH + stripeH + infoH + footerH;
  const ctx = canvas.getContext("2d");
  const imgW = canvas.width;
  const imgH = canvas.height;
  ctx.drawImage(img, 0, 0, photoW, photoH);

  // Top-left badge
  const bFont = Math.round(photoH * 0.042);
  const sFont = Math.round(bFont * 0.78);
  ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
  const lW = ctx.measureText(label).width;
  let sW = 0;
  if (subtitle) { ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`; sW = ctx.measureText(subtitle).width; }
  const padX = Math.round(bFont * 0.85);
  const padY = Math.round(bFont * 0.5);
  const bW = Math.max(lW, sW) + padX * 2;
  const bH = bFont + (subtitle ? sFont + Math.round(bFont * 0.35) : 0) + padY * 2;
  ctx.fillStyle = RED;
  ctx.fillRect(0, 0, bW, bH);
  ctx.fillStyle = WHITE;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
  const lY = subtitle ? padY + bFont * 0.55 : bH / 2;
  ctx.fillText(label, bW / 2, lY);
  if (subtitle) {
    ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(subtitle, bW / 2, lY + bFont * 0.75);
  }

  // Red stripe + info section
  ctx.fillStyle = RED;
  ctx.fillRect(0, photoH, imgW, stripeH);
  if (hasInfo) {
    const infoY = photoH + stripeH;
    ctx.fillStyle = WHITE;
    ctx.fillRect(0, infoY, imgW, infoH);
    const addrFont = Math.round(infoH * 0.32);
    const specFont = Math.round(infoH * 0.22);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if (addrLine && specLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `800 ${addrFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(addrLine, imgW / 2, infoY + infoH * 0.36);
      ctx.fillStyle = "#4A453D";
      ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, imgW / 2, infoY + infoH * 0.72);
    } else if (addrLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `800 ${addrFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(addrLine, imgW / 2, infoY + infoH / 2);
    } else if (specLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `700 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, imgW / 2, infoY + infoH / 2);
    }
  }

  // Navy footer: logo left, team text + headshot circle on the right
  const footerY = imgH - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, imgW, footerH);
  const fpadX = Math.round(imgW * 0.025);
  let pgTextEndX = fpadX;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.55);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
    // "PREMIER GROUP" text next to the RE/MAX balloon logo
    const pgFont = Math.round(footerH * 0.19);
    ctx.font = `800 ${pgFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillStyle = CREAM;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("PREMIER GROUP", fpadX + logoW + 12, footerY + footerH / 2);
    pgTextEndX = fpadX + logoW + 12 + ctx.measureText("PREMIER GROUP").width;
  }
  const hr = Math.round(footerH * 0.4);
  const hCX = imgW - fpadX - hr;
  const hCY = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCX, hCY, hr, CREAM);
  const textRightEdge = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCX - hr - Math.round(footerH * 0.15)
    : imgW - fpadX;
  const fFont = Math.round(footerH * 0.26);
  const fsFont = Math.round(fFont * 0.85);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 ${fFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdge, footerY + footerH * 0.37);
  ctx.font = `500 ${fsFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdge, footerY + footerH * 0.72);
}

// STYLE 2 — "Bold Side Panel": navy panel on the left with headline + price
// + address + specs + team info; photo takes the right side.
function renderSidePanelStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  // Panel width = 36% of total output width
  const panelRatio = 0.36;
  // Total output: panel width + photo width = fit photo into (1 - panelRatio) share
  const outW = Math.round(photoW / (1 - panelRatio));
  const outH = photoH;
  const panelW = Math.round(outW * panelRatio);
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");

  // Draw navy panel on left
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, panelW, outH);

  // Draw photo on right
  ctx.drawImage(img, panelW, 0, outW - panelW, outH);

  // ─── Panel content ───
  const padX = Math.round(panelW * 0.09);
  const headlineFont = Math.round(outH * 0.07);
  const priceFont = Math.round(outH * 0.055);
  const addrFont = Math.round(outH * 0.023);
  const specFont = Math.round(outH * 0.019);
  const teamFont = Math.round(outH * 0.02);

  // RE/MAX logo at top of panel
  let topCursorY = Math.round(outH * 0.08);
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoW = panelW - padX * 2;
    const logoH = Math.round(logoW * (logoImg.naturalHeight / logoImg.naturalWidth));
    ctx.drawImage(logoImg, padX, topCursorY, logoW, logoH);
    topCursorY += logoH + Math.round(outH * 0.05);
  }

  // Headline (JUST LISTED, SOLD, etc.) — big and bold
  ctx.fillStyle = WHITE;
  ctx.textAlign = "left"; ctx.textBaseline = "top";
  ctx.font = `900 ${headlineFont}px 'Helvetica Neue', Arial, sans-serif`;
  // Wrap if long
  const words = label.split(" ");
  const lines = [];
  const maxW = panelW - padX * 2;
  let line = "";
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line); line = w;
    } else { line = test; }
  }
  if (line) lines.push(line);
  for (const l of lines) {
    ctx.fillText(l, padX, topCursorY);
    topCursorY += Math.round(headlineFont * 1.0);
  }
  topCursorY += Math.round(outH * 0.02);

  // Price (subtitle) — big with cream accent
  if (subtitle) {
    ctx.fillStyle = CREAM;
    ctx.font = `800 ${priceFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(subtitle, padX, topCursorY);
    topCursorY += Math.round(priceFont * 1.3);
  }

  // Thin red divider
  const divY = topCursorY;
  ctx.fillStyle = RED;
  ctx.fillRect(padX, divY, Math.round(panelW * 0.3), Math.max(3, Math.round(outH * 0.005)));
  topCursorY += Math.round(outH * 0.04);

  // Address + specs
  if (addrLine) {
    ctx.fillStyle = WHITE;
    ctx.font = `700 ${addrFont}px 'Helvetica Neue', Arial, sans-serif`;
    // Simple wrap
    const addrWords = addrLine.split(" ");
    let aline = "";
    const aMaxW = panelW - padX * 2;
    for (const w of addrWords) {
      const test = aline ? aline + " " + w : w;
      if (ctx.measureText(test).width > aMaxW && aline) {
        ctx.fillText(aline, padX, topCursorY);
        topCursorY += Math.round(addrFont * 1.2);
        aline = w;
      } else { aline = test; }
    }
    if (aline) { ctx.fillText(aline, padX, topCursorY); topCursorY += Math.round(addrFont * 1.2); }
    topCursorY += Math.round(outH * 0.008);
  }
  if (specLine) {
    ctx.fillStyle = "#B8C2D6";
    ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(specLine, padX, topCursorY);
  }

  // Team info anchored at bottom of panel
  const bottomY = outH - Math.round(outH * 0.06);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  ctx.font = `800 ${teamFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", padX, bottomY);
  ctx.font = `500 ${Math.round(teamFont * 0.85)}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("360-431-5915  •  RE/MAX PREMIER GROUP", padX, bottomY + Math.round(teamFont * 1.3));
}

// STYLE 3 — "Magazine Feature": photo takes full area with elegant dark
// gradient over the bottom; address + specs sit elegantly on top of the
// photo; small badge in top-right corner; subtle brand mark at bottom.
function renderMagazineStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  canvas.width = photoW;
  canvas.height = photoH;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, photoW, photoH);

  // Soft dark gradient at the bottom 42% of the image so text is readable
  const gradientStart = photoH * 0.58;
  const grad = ctx.createLinearGradient(0, gradientStart, 0, photoH);
  grad.addColorStop(0, "rgba(10,18,33,0)");
  grad.addColorStop(0.5, "rgba(10,18,33,0.55)");
  grad.addColorStop(1, "rgba(10,18,33,0.9)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, gradientStart, photoW, photoH - gradientStart);

  // ─── Top-right badge (smaller, more subtle) ───
  const bFont = Math.round(photoH * 0.028);
  const sFont = Math.round(bFont * 0.82);
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
  const lW = ctx.measureText(label).width;
  let sW = 0;
  if (subtitle) { ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`; sW = ctx.measureText(subtitle).width; }
  const bPadX = Math.round(bFont * 1.0);
  const bPadY = Math.round(bFont * 0.6);
  const bW = Math.max(lW, sW) + bPadX * 2;
  const bH = bFont + (subtitle ? sFont + Math.round(bFont * 0.35) : 0) + bPadY * 2;
  const margin = Math.round(photoH * 0.035);
  const bX = photoW - bW - margin;
  const bY = margin;
  ctx.fillStyle = RED;
  ctx.fillRect(bX, bY, bW, bH);
  ctx.fillStyle = WHITE;
  ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
  const lY = subtitle ? bY + bPadY + bFont * 0.55 : bY + bH / 2;
  ctx.fillText(label, bX + bW / 2, lY);
  if (subtitle) {
    ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(subtitle, bX + bW / 2, lY + bFont * 0.75);
  }

  // ─── Address + specs on the gradient ───
  const padX = Math.round(photoW * 0.045);
  const addrFont = Math.round(photoH * 0.042);
  const specFont = Math.round(photoH * 0.025);
  const teamFont = Math.round(photoH * 0.022);

  // Red accent bar
  const accentY = Math.round(photoH * 0.78);
  ctx.fillStyle = RED;
  ctx.fillRect(padX, accentY, Math.round(photoW * 0.08), Math.max(4, Math.round(photoH * 0.006)));

  // Address (large, white, elegant)
  if (addrLine) {
    ctx.fillStyle = WHITE;
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
    ctx.fillText(addrLine, padX, accentY + Math.round(photoH * 0.055));
  }

  // Specs
  if (specLine) {
    ctx.fillStyle = "rgba(245, 241, 232, 0.85)";
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(specLine, padX, accentY + Math.round(photoH * 0.085));
  }

  // Bottom-right: small logo + team info
  const bottomY = photoH - margin;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(photoH * 0.035);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, photoW - logoW - margin, bottomY - logoH - Math.round(teamFont * 1.6), logoW, logoH);
  }
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${teamFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM  •  360-431-5915", photoW - margin, bottomY);
}

// STYLE — "Split Banner": clean modern layout. Photo on top; a solid red
// stripe cuts across with the label centered in white; a cream info block
// below carries address + specs in bold serif; navy footer with team info.
// Reads as polished, graphic-design professional.
function renderSplitBannerStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  const bannerH = Math.round(photoH * 0.11);
  const infoH = (addrLine || specLine) ? Math.round(photoH * 0.14) : 0;
  const footerH = Math.round(photoH * 0.085);
  canvas.width = photoW;
  canvas.height = photoH + bannerH + infoH + footerH;
  const ctx = canvas.getContext("2d");
  const imgW = canvas.width;
  const imgH = canvas.height;
  ctx.drawImage(img, 0, 0, photoW, photoH);

  // ─── Red banner strip ───
  ctx.fillStyle = RED;
  ctx.fillRect(0, photoH, imgW, bannerH);
  const bFont = Math.round(bannerH * 0.42);
  const bsFont = Math.round(bFont * 0.72);
  ctx.fillStyle = WHITE;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
  if (subtitle) {
    ctx.fillText(label, imgW / 2, photoH + bannerH * 0.38);
    ctx.font = `700 ${bsFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(subtitle, imgW / 2, photoH + bannerH * 0.72);
  } else {
    ctx.fillText(label, imgW / 2, photoH + bannerH / 2);
  }

  // ─── Cream info block ───
  if (infoH > 0) {
    const infoY = photoH + bannerH;
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, infoY, imgW, infoH);
    const addrFont = Math.round(infoH * 0.28);
    const specFont = Math.round(infoH * 0.18);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if (addrLine && specLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      ctx.fillText(addrLine, imgW / 2, infoY + infoH * 0.36);
      ctx.fillStyle = "#4A453D";
      ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, imgW / 2, infoY + infoH * 0.72);
    } else if (addrLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      ctx.fillText(addrLine, imgW / 2, infoY + infoH / 2);
    } else if (specLine) {
      ctx.fillStyle = NAVY;
      ctx.font = `700 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, imgW / 2, infoY + infoH / 2);
    }
  }

  // ─── Navy footer ───
  const footerY = imgH - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, imgW, footerH);
  const fpadX = Math.round(imgW * 0.025);
  let pgTextEndX = fpadX;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.55);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
    // "PREMIER GROUP" text next to the RE/MAX balloon logo
    const pgFont = Math.round(footerH * 0.19);
    ctx.font = `800 ${pgFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillStyle = CREAM;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("PREMIER GROUP", fpadX + logoW + 12, footerY + footerH / 2);
    pgTextEndX = fpadX + logoW + 12 + ctx.measureText("PREMIER GROUP").width;
  }
  const hr = Math.round(footerH * 0.4);
  const hCX = imgW - fpadX - hr;
  const hCY = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCX, hCY, hr, CREAM);
  const textRightEdge = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCX - hr - Math.round(footerH * 0.15)
    : imgW - fpadX;
  const fFont = Math.round(footerH * 0.26);
  const fsFont = Math.round(fFont * 0.85);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 ${fFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdge, footerY + footerH * 0.37);
  ctx.font = `500 ${fsFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdge, footerY + footerH * 0.72);
}

// STYLE — "Minimal Luxury": editorial / high-end feel. Full photo with a thin
// inset white hairline border, a small pill badge in the top-right, elegant
// serif address text in the bottom-left on a soft gradient, small logo + team
// contact anchored to the bottom-right. No big footer bar — reads as upscale.
function renderMinimalLuxuryStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  canvas.width = photoW;
  canvas.height = photoH;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, photoW, photoH);

  // ─── Soft gradient at the bottom-left for text contrast ───
  const grad = ctx.createLinearGradient(0, photoH * 0.6, 0, photoH);
  grad.addColorStop(0, "rgba(10,18,33,0)");
  grad.addColorStop(1, "rgba(10,18,33,0.72)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, Math.round(photoH * 0.6), photoW, Math.round(photoH * 0.4));

  // ─── Thin inset hairline border for editorial feel ───
  const insetPx = Math.round(photoH * 0.025);
  const borderPx = Math.max(2, Math.round(photoH * 0.004));
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = borderPx;
  ctx.strokeRect(insetPx, insetPx, photoW - insetPx * 2, photoH - insetPx * 2);

  // ─── Rounded pill badge, top-right ───
  if (label) {
    const bFont = Math.round(photoH * 0.028);
    const sFont = Math.round(bFont * 0.78);
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lW = ctx.measureText(label).width;
    let sW = 0;
    if (subtitle) { ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`; sW = ctx.measureText(subtitle).width; }
    const bPadX = Math.round(bFont * 1.2);
    const bPadY = Math.round(bFont * 0.6);
    const bW = Math.max(lW, sW) + bPadX * 2;
    const bH = bFont + (subtitle ? sFont + Math.round(bFont * 0.35) : 0) + bPadY * 2;
    const margin = Math.round(photoH * 0.055);
    const bX = photoW - bW - margin;
    const bY = margin;
    const r = bH / 2;
    // Rounded pill
    ctx.fillStyle = RED;
    ctx.beginPath();
    ctx.moveTo(bX + r, bY);
    ctx.lineTo(bX + bW - r, bY);
    ctx.quadraticCurveTo(bX + bW, bY, bX + bW, bY + r);
    ctx.lineTo(bX + bW, bY + bH - r);
    ctx.quadraticCurveTo(bX + bW, bY + bH, bX + bW - r, bY + bH);
    ctx.lineTo(bX + r, bY + bH);
    ctx.quadraticCurveTo(bX, bY + bH, bX, bY + bH - r);
    ctx.lineTo(bX, bY + r);
    ctx.quadraticCurveTo(bX, bY, bX + r, bY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = WHITE;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lY = subtitle ? bY + bPadY + bFont * 0.55 : bY + bH / 2;
    ctx.fillText(label, bX + bW / 2, lY);
    if (subtitle) {
      ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(subtitle, bX + bW / 2, lY + bFont * 0.75);
    }
  }

  // ─── Address, bottom-left in elegant serif ───
  const margin = Math.round(photoH * 0.055);
  const addrFont = Math.round(photoH * 0.045);
  const specFont = Math.round(photoH * 0.023);
  const teamFont = Math.round(photoH * 0.02);
  const bottomY = photoH - margin;

  // Small red accent bar above address
  if (addrLine || specLine) {
    ctx.fillStyle = RED;
    ctx.fillRect(margin, bottomY - Math.round(photoH * 0.11),
                 Math.round(photoW * 0.07), Math.max(3, Math.round(photoH * 0.005)));
  }

  if (addrLine) {
    ctx.fillStyle = WHITE;
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.font = `700 ${addrFont}px Georgia, 'Times New Roman', serif`;
    ctx.fillText(addrLine, margin, bottomY - Math.round(photoH * 0.055));
  }
  if (specLine) {
    ctx.fillStyle = "rgba(245, 241, 232, 0.9)";
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.font = `500 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(specLine, margin, bottomY - Math.round(photoH * 0.025));
  }

  // ─── Small logo + team contact, bottom-right ───
  const bottomRightY = photoH - margin;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(photoH * 0.035);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, photoW - logoW - margin, bottomRightY - logoH - Math.round(teamFont * 1.6), logoW, logoH);
  }
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${teamFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM  •  360-431-5915", photoW - margin, bottomRightY);
}

// STYLE — "Film Strip": cinematic letterboxed look. Thin navy bar at the top
// with the label on the left and price on the right; thin navy bar at the
// bottom with logo + team on the left and address + specs on the right. The
// photo sits full-width in the middle. Reads as modern, widescreen, premium.
function renderFilmStripStyle(canvas, payload) {
  const { img, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const photoW = img.naturalWidth;
  const photoH = img.naturalHeight;
  const topBarH = Math.round(photoH * 0.085);
  const bottomBarH = Math.round(photoH * 0.11);
  canvas.width = photoW;
  canvas.height = photoH + topBarH + bottomBarH;
  const ctx = canvas.getContext("2d");
  const imgW = canvas.width;
  const imgH = canvas.height;

  // ─── Top navy bar ───
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, imgW, topBarH);
  const tFont = Math.round(topBarH * 0.42);
  const tsFont = Math.round(tFont * 0.78);
  const tPadX = Math.round(imgW * 0.025);
  // Label on left
  if (label) {
    ctx.fillStyle = WHITE;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.font = `900 ${tFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillText(label, tPadX, topBarH / 2);
  }
  // Price (subtitle) on right in red
  if (subtitle) {
    ctx.fillStyle = RED;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    ctx.font = `800 ${tsFont}px 'Helvetica Neue', Arial, sans-serif`;
    // Measure to add a small red accent bar before it
    const sW = ctx.measureText(subtitle).width;
    const accentY = Math.round(topBarH * 0.5);
    const accentX2 = imgW - tPadX - sW - Math.round(tsFont * 0.5);
    ctx.fillRect(accentX2 - Math.round(tsFont * 0.6), accentY - Math.max(2, Math.round(tsFont * 0.1)),
                 Math.round(tsFont * 0.6), Math.max(4, Math.round(tsFont * 0.2)));
    ctx.fillStyle = CREAM;
    ctx.fillText(subtitle, imgW - tPadX, topBarH / 2);
  }

  // ─── Photo in the middle ───
  ctx.drawImage(img, 0, topBarH, photoW, photoH);

  // ─── Bottom navy bar ───
  const botY = topBarH + photoH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, botY, imgW, bottomBarH);
  // Logo + team on LEFT
  const bPadX = Math.round(imgW * 0.025);
  let leftCursor = bPadX;
  if (logoImg && logoImg.naturalWidth > 0) {
    const lH = Math.round(bottomBarH * 0.5);
    const lW = Math.round(lH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, leftCursor, botY + (bottomBarH - lH) / 2, lW, lH);
    leftCursor += lW + Math.round(bottomBarH * 0.15);
  }
  const teamFont = Math.round(bottomBarH * 0.22);
  const teamSubFont = Math.round(teamFont * 0.82);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "left"; ctx.textBaseline = "middle";
  ctx.font = `800 ${teamFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", leftCursor, botY + bottomBarH * 0.38);
  ctx.font = `500 ${teamSubFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("360-431-5915", leftCursor, botY + bottomBarH * 0.72);

  // Address + specs on RIGHT
  if (addrLine || specLine) {
    const addrFont = Math.round(bottomBarH * 0.24);
    const specFont = Math.round(bottomBarH * 0.18);
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    if (addrLine) {
      ctx.fillStyle = WHITE;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
      ctx.fillText(addrLine, imgW - bPadX, botY + bottomBarH * (specLine ? 0.38 : 0.5));
    }
    if (specLine) {
      ctx.fillStyle = "#B8C2D6";
      ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, imgW - bPadX, botY + bottomBarH * (addrLine ? 0.72 : 0.5));
    }
  }
}

// STYLE — "Photo Tour": one listing shown with multiple photos in a grid.
// 1200x1200 square. Header: red JUST LISTED (or whatever) badge + big
// serif address centered. Middle: a 2x2, 2x3, or 3x2 grid of photos
// depending on count. Footer: navy with logo + specs + team contact.
function renderPhotoTourStyle(canvas, payload) {
  const { imgs, logoImg, headshotImg, colors, label, subtitle, addrLine, specLine } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const n = Math.min(imgs.length, 6);
  const SIZE = 1200;
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");

  // Cream background
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // ─── Header (top band) ───
  const headerH = 180;
  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, SIZE, headerH);

  // Red badge on left with label (and optional subtitle/price)
  if (label) {
    const bFont = 36;
    const sFont = 24;
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lW = ctx.measureText(label).width;
    let sW = 0;
    if (subtitle) { ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`; sW = ctx.measureText(subtitle).width; }
    const bPadX = 24;
    const bPadY = 14;
    const bW = Math.max(lW, sW) + bPadX * 2;
    const bH = bFont + (subtitle ? sFont + 10 : 0) + bPadY * 2;
    const bX = 40;
    const bY = (headerH - bH) / 2;
    ctx.fillStyle = RED;
    ctx.fillRect(bX, bY, bW, bH);
    ctx.fillStyle = WHITE;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `900 ${bFont}px 'Helvetica Neue', Arial, sans-serif`;
    const lY = subtitle ? bY + bPadY + bFont * 0.55 : bY + bH / 2;
    ctx.fillText(label, bX + bW / 2, lY);
    if (subtitle) {
      ctx.font = `700 ${sFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(subtitle, bX + bW / 2, lY + bFont * 0.75);
    }
  }

  // Address centered on the right side
  if (addrLine) {
    ctx.fillStyle = NAVY;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    // Fit text — shrink if too wide
    let addrFont = 44;
    ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
    const rightEdge = SIZE - 40;
    const maxAddrW = SIZE * 0.55;
    while (ctx.measureText(addrLine).width > maxAddrW && addrFont > 24) {
      addrFont -= 2;
      ctx.font = `800 ${addrFont}px Georgia, 'Times New Roman', serif`;
    }
    ctx.fillText(addrLine, rightEdge, headerH / 2 - (specLine ? 14 : 0));
    if (specLine) {
      ctx.fillStyle = "#4A453D";
      ctx.font = `600 22px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specLine, rightEdge, headerH / 2 + 22);
    }
  }

  // Thin red stripe below header
  ctx.fillStyle = RED;
  ctx.fillRect(0, headerH, SIZE, 6);

  // ─── Photo grid ───
  const gridTop = headerH + 6;
  const footerH = 150;
  const gridH = SIZE - gridTop - footerH;
  const gap = 8;

  // Pick layout by count. All layouts aim to use all `n` photos nicely.
  let cells = [];
  if (n === 2) {
    const w = (SIZE - gap) / 2;
    cells = [
      { x: 0, y: gridTop, w, h: gridH },
      { x: w + gap, y: gridTop, w, h: gridH },
    ];
  } else if (n === 3) {
    // 1 big on left, 2 stacked on right
    const bigW = (SIZE - gap) * 0.6;
    const smallW = SIZE - bigW - gap;
    const smallH = (gridH - gap) / 2;
    cells = [
      { x: 0, y: gridTop, w: bigW, h: gridH },
      { x: bigW + gap, y: gridTop, w: smallW, h: smallH },
      { x: bigW + gap, y: gridTop + smallH + gap, w: smallW, h: smallH },
    ];
  } else if (n === 4) {
    const w = (SIZE - gap) / 2;
    const h = (gridH - gap) / 2;
    cells = [
      { x: 0, y: gridTop, w, h },
      { x: w + gap, y: gridTop, w, h },
      { x: 0, y: gridTop + h + gap, w, h },
      { x: w + gap, y: gridTop + h + gap, w, h },
    ];
  } else {
    // 5 or 6: 3 columns, 2 rows
    const cols = 3;
    const rows = n === 5 ? 2 : 2;
    const w = (SIZE - gap * (cols - 1)) / cols;
    const h = (gridH - gap * (rows - 1)) / rows;
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols);
      const col = i % cols;
      cells.push({ x: col * (w + gap), y: gridTop + row * (h + gap), w, h });
    }
  }

  // Draw photos CONTAIN-fit into each cell so the whole house is visible.
  // Real-estate shots are usually ~3:2 landscape; cover-cropping into
  // square or vertical cells was chopping the roof off or cutting the
  // house in half. Contain-fit scales each photo down proportionally so
  // nothing is cropped — any leftover space in the cell is filled with
  // CREAM so the letterbox bars blend into the brand palette.
  for (let i = 0; i < Math.min(n, cells.length); i++) {
    const img = imgs[i];
    const cell = cells[i];
    // Fill the cell with CREAM first so letterbox bars look intentional
    ctx.fillStyle = CREAM;
    ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
    const srcRatio = img.naturalWidth / img.naturalHeight;
    const cellRatio = cell.w / cell.h;
    let dw, dh, dx, dy;
    if (srcRatio > cellRatio) {
      // Source wider than cell → fit width, letterbox top+bottom
      dw = cell.w;
      dh = cell.w / srcRatio;
      dx = cell.x;
      dy = cell.y + (cell.h - dh) / 2;
    } else {
      // Source taller than cell → fit height, letterbox sides
      dh = cell.h;
      dw = cell.h * srcRatio;
      dx = cell.x + (cell.w - dw) / 2;
      dy = cell.y;
    }
    ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, dx, dy, dw, dh);
  }

  // ─── Navy footer ───
  const footerY = SIZE - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, SIZE, footerH);
  const fpadX = 40;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.5);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
  }
  const hrPT = Math.round(footerH * 0.4);
  const hCXPT = SIZE - fpadX - hrPT;
  const hCYPT = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCXPT, hCYPT, hrPT, CREAM);
  const textRightEdgePT = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCXPT - hrPT - Math.round(footerH * 0.15)
    : SIZE - fpadX;
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 32px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdgePT, footerY + footerH * 0.37);
  ctx.font = `500 24px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdgePT, footerY + footerH * 0.72);
}

// STYLE 4 — "Multi-Listing Collage": multiple properties in one graphic.
// Layout depends on count:
//   2 listings → side-by-side (2 columns)
//   3 listings → 1 large on left, 2 stacked on right
//   4 listings → 2x2 grid
//   5-6 listings → 3-across grid
// Each cell shows photo + address + specs + price. Shared header with the
// label (JUST LISTED, SOLD, etc.) and shared navy footer with team branding.
function renderCollageStyle(canvas, payload) {
  const { imgs, extraImgs, listings, logoImg, headshotImg, colors, label } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const n = Math.min(imgs.length, 6); // cap at 6
  // For n=2, if both listings have an extra photo, we lay out a 2x2 grid
  // (covers on top row, extras on bottom row) so there's no empty padding.
  const use2x2 = n === 2 && Array.isArray(extraImgs)
    && extraImgs.filter(e => e && e.naturalWidth).length === 2;

  // Fixed output canvas size (1200x1200 — square, great for Instagram)
  const outW = 1200;
  const outH = 1200;
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");

  // Full navy background
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, outW, outH);

  // ─── TOP HEADER ───
  const headerH = Math.round(outH * 0.11);
  // Red accent strip inside the navy header
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, outW, headerH);

  // Headline text (big, white, centered)
  const headlineText = n > 1 ? `${label} - ${n} HOMES` : label;
  ctx.fillStyle = WHITE;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const headlineSize = Math.round(headerH * 0.5);
  ctx.font = `900 ${headlineSize}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText(headlineText, outW / 2, headerH / 2);

  // Thin red divider
  const dividerH = Math.max(4, Math.round(outH * 0.007));
  ctx.fillStyle = RED;
  ctx.fillRect(0, headerH, outW, dividerH);

  // ─── FOOTER ───
  const footerH = Math.round(outH * 0.095);
  const footerY = outH - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, outW, footerH);
  const fpadX = Math.round(outW * 0.025);
  let pgTextEndX = fpadX;
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.55);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
    // "PREMIER GROUP" text next to the RE/MAX balloon logo
    const pgFont = Math.round(footerH * 0.19);
    ctx.font = `800 ${pgFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillStyle = CREAM;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("PREMIER GROUP", fpadX + logoW + 12, footerY + footerH / 2);
    pgTextEndX = fpadX + logoW + 12 + ctx.measureText("PREMIER GROUP").width;
  }
  const hrC = Math.round(footerH * 0.4);
  const hCXC = outW - fpadX - hrC;
  const hCYC = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCXC, hCYC, hrC, CREAM);
  const textRightEdgeC = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCXC - hrC - Math.round(footerH * 0.15)
    : outW - fpadX;
  const fFont = Math.round(footerH * 0.26);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 ${fFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdgeC, footerY + footerH * 0.37);
  ctx.font = `500 ${Math.round(fFont * 0.85)}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdgeC, footerY + footerH * 0.72);

  // ─── COLLAGE AREA ───
  const collageY = headerH + dividerH;
  const collageH = footerY - collageY;
  const gap = Math.round(outW * 0.015);
  const outerPad = Math.round(outW * 0.025);

  // Decide grid layout
  let cells;
  if (use2x2) {
    // 2 listings with an extra photo each — lay out as 2x2 (covers on top
    // row, extras on bottom row). Cells are landscape (ratio ~1.3 — wider
    // than 3:2) so cover-crop trims a little off top/bottom (sky/foreground)
    // and preserves the full width of every house.
    const cellW = Math.floor((outW - outerPad * 2 - gap) / 2);
    const cellH = Math.floor((collageH - outerPad * 2 - gap) / 2);
    cells = [
      { x: outerPad,                y: collageY + outerPad,                w: cellW, h: cellH, i: 0, isCover: true,  listingIdx: 0 },
      { x: outerPad + cellW + gap,  y: collageY + outerPad,                w: cellW, h: cellH, i: 1, isCover: true,  listingIdx: 1 },
      { x: outerPad,                y: collageY + outerPad + cellH + gap,  w: cellW, h: cellH, i: 2, isCover: false, listingIdx: 0 },
      { x: outerPad + cellW + gap,  y: collageY + outerPad + cellH + gap,  w: cellW, h: cellH, i: 3, isCover: false, listingIdx: 1 },
    ];
  } else if (n === 2) {
    // Shape the 2-up cells to match real-estate photos (3:2 landscape) so
    // cover-crop doesn't slice houses in half. Vertical remainder becomes
    // centered navy padding — same navy-panel look as the branded posts.
    const cellW = Math.floor((outW - outerPad * 2 - gap) / 2);
    const idealH = Math.round(cellW / 1.5); // 3:2
    const availH = collageH - outerPad * 2;
    const cellH = Math.min(idealH, availH);
    const yOffset = Math.max(0, Math.round((availH - cellH) / 2));
    cells = [
      { x: outerPad, y: collageY + outerPad + yOffset, w: cellW, h: cellH, i: 0 },
      { x: outerPad + cellW + gap, y: collageY + outerPad + yOffset, w: cellW, h: cellH, i: 1 },
    ];
  } else if (n === 3) {
    const bigW = Math.floor((outW - outerPad * 2 - gap) * 0.56);
    const smallW = outW - outerPad * 2 - gap - bigW;
    const totalH = collageH - outerPad * 2;
    const smallH = Math.floor((totalH - gap) / 2);
    cells = [
      { x: outerPad, y: collageY + outerPad, w: bigW, h: totalH, i: 0 },
      { x: outerPad + bigW + gap, y: collageY + outerPad, w: smallW, h: smallH, i: 1 },
      { x: outerPad + bigW + gap, y: collageY + outerPad + smallH + gap, w: smallW, h: smallH, i: 2 },
    ];
  } else if (n === 4) {
    const cellW = Math.floor((outW - outerPad * 2 - gap) / 2);
    const cellH = Math.floor((collageH - outerPad * 2 - gap) / 2);
    cells = [
      { x: outerPad, y: collageY + outerPad, w: cellW, h: cellH, i: 0 },
      { x: outerPad + cellW + gap, y: collageY + outerPad, w: cellW, h: cellH, i: 1 },
      { x: outerPad, y: collageY + outerPad + cellH + gap, w: cellW, h: cellH, i: 2 },
      { x: outerPad + cellW + gap, y: collageY + outerPad + cellH + gap, w: cellW, h: cellH, i: 3 },
    ];
  } else {
    // 5-6 listings: 3 across, 2 rows (6 slots; 5 uses first 5)
    const cols = 3;
    const rows = Math.ceil(n / cols);
    const cellW = Math.floor((outW - outerPad * 2 - gap * (cols - 1)) / cols);
    const cellH = Math.floor((collageH - outerPad * 2 - gap * (rows - 1)) / rows);
    cells = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols);
      const col = i % cols;
      cells.push({
        x: outerPad + col * (cellW + gap),
        y: collageY + outerPad + row * (cellH + gap),
        w: cellW, h: cellH, i,
      });
    }
  }

  // Draw each cell: cover-crop the photo, then overlay a small gradient
  // caption area at the bottom with address + price. In 2x2 mode, the
  // bottom-row cells are the extra photos (listingIdx controls which
  // listing's info the caption uses, isCover=false skips the caption).
  for (const cell of cells) {
    let im, listing;
    if (use2x2) {
      im = cell.isCover ? imgs[cell.listingIdx] : extraImgs[cell.listingIdx];
      listing = listings[cell.listingIdx];
    } else {
      im = imgs[cell.i];
      listing = listings[cell.i];
    }
    if (!im) continue;

    // Cover-fit crop
    const srcAspect = im.naturalWidth / im.naturalHeight;
    const dstAspect = cell.w / cell.h;
    let sx = 0, sy = 0, sw = im.naturalWidth, sh = im.naturalHeight;
    if (srcAspect > dstAspect) {
      sw = Math.round(im.naturalHeight * dstAspect);
      sx = Math.round((im.naturalWidth - sw) / 2);
    } else {
      sh = Math.round(im.naturalWidth / dstAspect);
      sy = Math.round((im.naturalHeight - sh) / 2);
    }
    ctx.drawImage(im, sx, sy, sw, sh, cell.x, cell.y, cell.w, cell.h);

    // In 2x2 mode, only the top-row (cover) cells carry the caption; the
    // bottom-row cells just show the extra photo cleanly.
    if (use2x2 && cell.isCover === false) continue;

    // Caption gradient at bottom of cell
    const capH = Math.round(cell.h * 0.3);
    const grad = ctx.createLinearGradient(cell.x, cell.y + cell.h - capH, cell.x, cell.y + cell.h);
    grad.addColorStop(0, "rgba(10,18,33,0)");
    grad.addColorStop(0.5, "rgba(10,18,33,0.55)");
    grad.addColorStop(1, "rgba(10,18,33,0.9)");
    ctx.fillStyle = grad;
    ctx.fillRect(cell.x, cell.y + cell.h - capH, cell.w, capH);

    // Caption text
    const capPadX = Math.round(cell.w * 0.045);
    const addrFont = Math.max(14, Math.round(cell.h * 0.065));
    const priceFont = Math.max(13, Math.round(cell.h * 0.055));
    const specFont = Math.max(11, Math.round(cell.h * 0.038));
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const addr = listing.address || "";
    ctx.fillStyle = WHITE;
    ctx.font = `800 ${addrFont}px 'Helvetica Neue', Arial, sans-serif`;
    // Trim long addresses
    let trimmed = addr;
    const maxW = cell.w - capPadX * 2;
    while (trimmed && ctx.measureText(trimmed).width > maxW) {
      trimmed = trimmed.slice(0, -1);
    }
    if (trimmed.length < addr.length) trimmed = trimmed.slice(0, -1) + "…";
    const addrY = cell.y + cell.h - capPadX - specFont - priceFont * 0.4;
    ctx.fillText(trimmed, cell.x + capPadX, addrY);

    // Specs line
    const specs = [];
    if (listing.beds) specs.push(`${listing.beds} BD`);
    if (listing.baths) specs.push(`${listing.baths} BA`);
    if (listing.sqft) specs.push(`${Number(listing.sqft).toLocaleString()} SF`);
    if (specs.length === 0 && listing.lotSize) specs.push(String(listing.lotSize).toUpperCase());
    if (specs.length > 0) {
      ctx.fillStyle = "rgba(245, 241, 232, 0.85)";
      ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specs.join("  ·  "), cell.x + capPadX, cell.y + cell.h - capPadX);
    }

    // Price badge (small red) top-right corner of each cell
    if (listing.listPrice) {
      const priceStr = `$${Number(listing.listPrice).toLocaleString()}`;
      ctx.font = `900 ${priceFont}px 'Helvetica Neue', Arial, sans-serif`;
      const pW = ctx.measureText(priceStr).width;
      const pPadX = Math.round(priceFont * 0.6);
      const pPadY = Math.round(priceFont * 0.35);
      const bW = pW + pPadX * 2;
      const bH = priceFont + pPadY * 2;
      ctx.fillStyle = RED;
      ctx.fillRect(cell.x + cell.w - bW, cell.y, bW, bH);
      ctx.fillStyle = WHITE;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(priceStr, cell.x + cell.w - bW / 2, cell.y + bH / 2);
    }
  }
}

// STYLE 5 — "Per-Listing Stack": 2 listings side-by-side, each a vertical
// column with its cover photo on top and 2 smaller photos below. Triggered
// when Jesse asks for room-specific interior shots ("kitchen", "living room",
// "bathroom") on a multi-listing post. Photos are contain-fit so the whole
// house is always visible, and letterbox bars are CREAM.
// Payload: { listings: [{ coverImg, extraImgs, address, city, state, beds, baths, sqft, lotSize, listPrice }, ...], logoImg, headshotImg, colors, label }
function renderPerListingStackStyle(canvas, payload) {
  const { listings, logoImg, headshotImg, colors, label } = payload;
  const { NAVY, RED, CREAM, WHITE } = colors;
  const outW = 1200;
  const outH = 1200;
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");

  // Navy backdrop (header + footer + gutters)
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, outW, outH);

  // ─── HEADER ───
  const headerH = Math.round(outH * 0.11);
  const headlineText = `${label} - 2 HOMES`;
  ctx.fillStyle = WHITE;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const headlineSize = Math.round(headerH * 0.5);
  ctx.font = `900 ${headlineSize}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText(headlineText, outW / 2, headerH / 2);

  // Thin red divider
  const dividerH = Math.max(4, Math.round(outH * 0.007));
  ctx.fillStyle = RED;
  ctx.fillRect(0, headerH, outW, dividerH);

  // ─── FOOTER ───
  const footerH = Math.round(outH * 0.095);
  const footerY = outH - footerH;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, footerY, outW, footerH);
  const fpadX = Math.round(outW * 0.025);
  if (logoImg && logoImg.naturalWidth > 0) {
    const logoH = Math.round(footerH * 0.55);
    const logoW = Math.round(logoH * (logoImg.naturalWidth / logoImg.naturalHeight));
    ctx.drawImage(logoImg, fpadX, footerY + (footerH - logoH) / 2, logoW, logoH);
    const pgFont = Math.round(footerH * 0.19);
    ctx.font = `800 ${pgFont}px 'Helvetica Neue', Arial, sans-serif`;
    ctx.fillStyle = CREAM;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("PREMIER GROUP", fpadX + logoW + 12, footerY + footerH / 2);
  }
  const hrS = Math.round(footerH * 0.4);
  const hCXS = outW - fpadX - hrS;
  const hCYS = footerY + footerH / 2;
  drawHeadshotCircle(ctx, headshotImg, hCXS, hCYS, hrS, CREAM);
  const textRightEdgeS = (headshotImg && headshotImg.naturalWidth > 0)
    ? hCXS - hrS - Math.round(footerH * 0.15)
    : outW - fpadX;
  const fFont = Math.round(footerH * 0.26);
  ctx.fillStyle = CREAM;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  ctx.font = `800 ${fFont}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("THE JESSE COPE TEAM", textRightEdgeS, footerY + footerH * 0.37);
  ctx.font = `500 ${Math.round(fFont * 0.85)}px 'Helvetica Neue', Arial, sans-serif`;
  ctx.fillText("jessecope@remax.net  •  360-431-5915", textRightEdgeS, footerY + footerH * 0.72);

  // ─── CONTENT AREA ───
  // 2x3 grid: 2 columns (one per listing), 3 rows (cover + 2 interior shots).
  // Each cell is sized LANDSCAPE (~1.9:1 — slightly wider than a 3:2 photo),
  // so cover-crop trims a little off top and bottom (sky and foreground) and
  // KEEPS the full width of every photo. Houses never get cut off at the
  // sides. Photos fill their cells completely — no letterbox, no uneven
  // padding, no tiny photos in an ocean of navy.
  const contentY = headerH + dividerH;
  const contentH = footerY - contentY;
  const gap = Math.round(outW * 0.012);
  const outerPad = Math.round(outW * 0.02);

  function drawCoverCrop(img, x, y, w, h) {
    ctx.fillStyle = NAVY;
    ctx.fillRect(x, y, w, h);
    if (!img || !img.naturalWidth) return;
    const srcRatio = img.naturalWidth / img.naturalHeight;
    const cellRatio = w / h;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (srcRatio > cellRatio) {
      sw = img.naturalHeight * cellRatio;
      sx = (img.naturalWidth - sw) / 2;
    } else {
      sh = img.naturalWidth / cellRatio;
      sy = (img.naturalHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  const cols = 2;
  const rows = 3;
  const cellW = Math.floor((outW - outerPad * 2 - gap * (cols - 1)) / cols);
  const cellH = Math.floor((contentH - outerPad * 2 - gap * (rows - 1)) / rows);

  // Caption band at the bottom of a cell (used on the cover only).
  function drawCoverCaption(x, y, w, h, listing) {
    const addr = (listing.address || "").toString();
    const addrFont = Math.max(16, Math.round(h * 0.17));
    const specFont = Math.max(12, Math.round(h * 0.12));
    const priceFont = Math.max(14, Math.round(h * 0.15));
    const capH = Math.round(h * 0.42);
    const capY = y + h - capH;
    // Gradient band
    const grad = ctx.createLinearGradient(x, capY, x, y + h);
    grad.addColorStop(0, "rgba(10, 20, 40, 0)");
    grad.addColorStop(0.35, "rgba(10, 20, 40, 0.55)");
    grad.addColorStop(1, "rgba(10, 20, 40, 0.92)");
    ctx.fillStyle = grad;
    ctx.fillRect(x, capY, w, capH);

    // Address
    ctx.fillStyle = WHITE;
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    let af = addrFont;
    ctx.font = `800 ${af}px 'Helvetica Neue', Arial, sans-serif`;
    while (ctx.measureText(addr.toUpperCase()).width > w - 24 && af > 14) {
      af -= 1;
      ctx.font = `800 ${af}px 'Helvetica Neue', Arial, sans-serif`;
    }
    const specs = [];
    if (listing.beds) specs.push(`${listing.beds} BD`);
    if (listing.baths) specs.push(`${listing.baths} BA`);
    if (listing.sqft) specs.push(`${Number(listing.sqft).toLocaleString()} SF`);
    if (specs.length === 0 && listing.lotSize) specs.push(String(listing.lotSize).toUpperCase());

    const padBottom = Math.round(h * 0.04);
    const specY = y + h - padBottom;
    const addrY = specs.length > 0 ? specY - specFont - 6 : specY;

    ctx.fillText(addr.toUpperCase(), x + 12, addrY);
    if (specs.length > 0) {
      ctx.fillStyle = "rgba(245, 241, 232, 0.9)";
      ctx.font = `600 ${specFont}px 'Helvetica Neue', Arial, sans-serif`;
      ctx.fillText(specs.join("  ·  "), x + 12, specY);
    }

    // Price badge (red) top-right over the cover photo
    if (listing.listPrice) {
      const priceStr = `$${Number(listing.listPrice).toLocaleString()}`;
      ctx.font = `900 ${priceFont}px 'Helvetica Neue', Arial, sans-serif`;
      const pW = ctx.measureText(priceStr).width;
      const pPadX = Math.round(priceFont * 0.6);
      const pPadY = Math.round(priceFont * 0.35);
      const bW = pW + pPadX * 2;
      const bH = priceFont + pPadY * 2;
      ctx.fillStyle = RED;
      ctx.fillRect(x + w - bW, y, bW, bH);
      ctx.fillStyle = WHITE;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(priceStr, x + w - bW / 2, y + bH / 2);
    }
  }

  for (let i = 0; i < Math.min(listings.length, 2); i++) {
    const listing = listings[i];
    const colX = outerPad + i * (cellW + gap);
    const extras = listing.extraImgs || [];

    // Row 0: cover photo (with address + specs + price badge)
    const row0Y = contentY + outerPad;
    drawCoverCrop(listing.coverImg, colX, row0Y, cellW, cellH);
    drawCoverCaption(colX, row0Y, cellW, cellH, listing);

    // Row 1: first interior shot
    const row1Y = row0Y + cellH + gap;
    drawCoverCrop(extras[0], colX, row1Y, cellW, cellH);

    // Row 2: second interior shot
    const row2Y = row1Y + cellH + gap;
    drawCoverCrop(extras[1], colX, row2Y, cellW, cellH);
  }
}

function BrandedOverlayGraphic({ overlay }) {
  const canvasRef = useRef(null);
  const [dataUrl, setDataUrl] = useState("");
  // Companion 9:16 Instagram Story version, rendered alongside the main graphic
  // for single-listing and uploaded-photo cases.
  const [storyDataUrl, setStoryDataUrl] = useState("");
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState("");
  const [styleUsed, setStyleUsed] = useState("");
  // Bumping this triggers a re-render with a new random style selection.
  const [renderNonce, setRenderNonce] = useState(0);
  // Photo-tour picker: which of overlay.tourPhotos should be included.
  // Default to the first 4 (cover + 3 others) to keep the initial tour clean.
  const [tourSelectedUrls, setTourSelectedUrls] = useState(null);

  // Per-listing-stack picker: stackPicks[listingIndex] is an array of up to 2
  // photo URLs that fill the bottom two slots of that listing's column. null
  // when the overlay isn't a stack layout.
  const [stackPicks, setStackPicks] = useState(null);

  // 2x2 collage picker: collagePicks[listingIndex] is a SINGLE photo URL
  // (the extra shown in the bottom row of that listing's column). null when
  // the overlay isn't a 2-listing collage that has extra photos.
  const [collagePicks, setCollagePicks] = useState(null);

  // When overlay changes, reset the tour selection to the first 4 photos.
  useEffect(() => {
    if (overlay && overlay.isTour && Array.isArray(overlay.tourPhotos)) {
      setTourSelectedUrls(new Set(overlay.tourPhotos.slice(0, 4).map(p => p.url)));
    } else {
      setTourSelectedUrls(null);
    }
  }, [overlay]);

  // When overlay changes AND it's a per-listing-stack, seed the picker with
  // the backend's default (first 2 non-cover photos per listing).
  useEffect(() => {
    if (overlay && overlay.isPerListingStack && Array.isArray(overlay.listings)) {
      const initial = overlay.listings.map(l => (l.extraPhotos || []).slice(0, 2));
      setStackPicks(initial);
    } else {
      setStackPicks(null);
    }
  }, [overlay]);

  // When overlay changes AND it's a 2-listing collage with available extras,
  // seed the 2x2 picker with the backend's default (first non-cover photo).
  useEffect(() => {
    if (overlay && overlay.isMulti && !overlay.isPerListingStack
        && Array.isArray(overlay.listings) && overlay.listings.length === 2
        && overlay.listings.every(l => (l.extraPhotos || []).length > 0)) {
      setCollagePicks(overlay.listings.map(l => l.extraPhotos[0]));
    } else {
      setCollagePicks(null);
    }
  }, [overlay]);

  function toggleTourPhoto(url) {
    setTourSelectedUrls(prev => {
      const next = new Set(prev || []);
      if (next.has(url)) {
        // Don't let user drop below 2
        if (next.size <= 2) return next;
        next.delete(url);
      } else {
        // Cap at 6
        if (next.size >= 6) return next;
        next.add(url);
      }
      return next;
    });
  }

  // Tap a thumbnail for listing lIdx:
  //   - already in the slots → remove it
  //   - not yet picked, a slot is open → add it
  //   - not yet picked, both slots full → rotate (drop first, append)
  function toggleStackPick(lIdx, url) {
    setStackPicks(prev => {
      if (!prev) return prev;
      const next = prev.map(a => [...a]);
      const slot = next[lIdx] || [];
      const idx = slot.indexOf(url);
      if (idx >= 0) {
        slot.splice(idx, 1);
      } else if (slot.length < 2) {
        slot.push(url);
      } else {
        slot.shift();
        slot.push(url);
      }
      next[lIdx] = slot;
      return next;
    });
  }

  function resetStackPicks() {
    if (!overlay || !overlay.isPerListingStack || !Array.isArray(overlay.listings)) return;
    setStackPicks(overlay.listings.map(l => (l.extraPhotos || []).slice(0, 2)));
  }

  // Set the single extra-photo slot for listing lIdx to url. If the user
  // taps the photo that's already selected, reset to the default.
  function setCollagePick(lIdx, url) {
    setCollagePicks(prev => {
      if (!prev) return prev;
      const next = [...prev];
      next[lIdx] = (prev[lIdx] === url && overlay.listings[lIdx].extraPhotos[0])
        ? overlay.listings[lIdx].extraPhotos[0]
        : url;
      return next;
    });
  }

  function resetCollagePicks() {
    if (!overlay || !overlay.isMulti || !Array.isArray(overlay.listings)) return;
    setCollagePicks(overlay.listings.map(l => (l.extraPhotos || [])[0] || null));
  }

  useEffect(() => {
    if (!overlay || !overlay.sourceUrl) return;
    let cancelled = false;

    const render = async () => {
      setRendering(true);
      setError("");
      setStoryDataUrl(""); // Clear any stale story version
      try {
        // Load the RE/MAX logo + Jesse's headshot (both embedded base64)
        const logoImg = new Image();
        try {
          await new Promise((resolve, reject) => {
            logoImg.onload = resolve;
            logoImg.onerror = () => reject(new Error("Logo load failed"));
            logoImg.src = REMAX_LOGO_DATA_URL;
          });
        } catch (e) { /* fallback: proceed without logo */ }
        const headshotImg = new Image();
        try {
          await new Promise((resolve, reject) => {
            headshotImg.onload = resolve;
            headshotImg.onerror = () => reject(new Error("Headshot load failed"));
            headshotImg.src = JESSE_HEADSHOT_DATA_URL;
          });
        } catch (e) { /* fallback: proceed without headshot */ }
        if (cancelled) return;

        // ─── BRAND COLORS ───
        const NAVY = "#1A2C47";
        const NAVY_DARK = "#0F1D33";
        const RED = "#C8102E";
        const CREAM = "#F5F1E8";
        const WHITE = "#FFFFFF";
        const colors = { NAVY, NAVY_DARK, RED, CREAM, WHITE };

        const canvas = canvasRef.current || document.createElement("canvas");
        let styleName = "";

        // ─── TESTIMONIAL PATH (highest priority) ───
        if (overlay.isTestimonial && overlay.quote) {
          let avatarImg = null;
          if (overlay.avatarUrl) {
            try {
              const img = new Image();
              // Data URL for an uploaded avatar; a signed URL would need crossOrigin
              if (!/^data:/.test(overlay.avatarUrl)) img.crossOrigin = "anonymous";
              await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error("Could not load avatar"));
                img.src = overlay.avatarUrl;
              });
              if (!cancelled) avatarImg = img;
            } catch (e) { /* avatar is optional */ }
          }
          if (cancelled) return;

          renderTestimonialStyle(canvas, {
            logoImg, headshotImg, colors, avatarImg,
            label: overlay.label || "CLIENT TESTIMONIAL",
            quote: overlay.quote,
            attribution: overlay.attribution || "Happy Client",
          });
          styleName = "TESTIMONIAL";
        } else
        // ─── PHOTO TOUR PATH (single listing, multiple photos) ───
        if (overlay.isTour && Array.isArray(overlay.tourPhotos) && overlay.tourPhotos.length >= 2) {
          // Use the user-selected order (click order = tour position). Fall
          // back to the first 4 original photos if selection is empty/stale.
          const sel = tourSelectedUrls || new Set(overlay.tourPhotos.slice(0, 4).map(p => p.url));
          const byUrl = new Map(overlay.tourPhotos.map(p => [p.url, p]));
          let toRender = Array.from(sel).map(url => byUrl.get(url)).filter(Boolean);
          if (toRender.length < 2) toRender = overlay.tourPhotos.slice(0, Math.min(4, overlay.tourPhotos.length));

          const imgs = await Promise.all(toRender.map(p => new Promise((resolve, reject) => {
            const im = new Image();
            im.crossOrigin = "anonymous";
            im.onload = () => resolve(im);
            im.onerror = () => reject(new Error(`Could not load photo`));
            im.src = p.url;
          })));
          if (cancelled) return;

          const listing = overlay.listing || {};
          const addrLine = [listing.address, listing.city, listing.state].filter(Boolean).join(", ");
          const specParts = [];
          if (listing.beds) specParts.push(`${listing.beds} BD`);
          if (listing.baths) specParts.push(`${listing.baths} BA`);
          if (listing.sqft) specParts.push(`${Number(listing.sqft).toLocaleString()} SQFT`);
          // Vacant land / lot listings: show lot size when there are no beds/baths/sqft
          if (specParts.length === 0 && listing.lotSize) specParts.push(String(listing.lotSize).toUpperCase());
          const specLine = specParts.join("  •  ");

          renderPhotoTourStyle(canvas, {
            imgs, logoImg, headshotImg, colors,
            label: overlay.label || "",
            subtitle: overlay.subtitle || "",
            addrLine, specLine,
          });
          styleName = "PHOTO_TOUR";
        } else
        // ─── PER-LISTING STACK PATH ───
        // Triggered when Jesse asks for room-specific interior shots on a
        // 2-listing post ("kitchen and living room below 1745 23rd..."). Each
        // listing gets a column with cover + 2 extras.
        if (overlay.isPerListingStack && Array.isArray(overlay.listings) && overlay.listings.length === 2) {
          const loadImg = (src) => new Promise((resolve) => {
            if (!src) return resolve(null);
            const im = new Image();
            im.crossOrigin = "anonymous";
            im.onload = () => resolve(im);
            im.onerror = () => resolve(null); // graceful: null → CREAM letterbox
            im.src = src;
          });
          const listingsLoaded = await Promise.all(overlay.listings.map(async (l, lIdx) => {
            // Picker overrides backend defaults when the user has changed
            // the slots. Falls back to overlay.extraPhotos on first render.
            const picked = (stackPicks && stackPicks[lIdx]) || l.extraPhotos || [];
            const [coverImg, ...extraImgs] = await Promise.all([
              loadImg(l.sourceUrl),
              ...picked.slice(0, 2).map(loadImg),
            ]);
            return {
              coverImg,
              extraImgs: extraImgs.filter(Boolean),
              address: l.address, city: l.city, state: l.state,
              beds: l.beds, baths: l.baths, sqft: l.sqft,
              lotSize: l.lotSize, listPrice: l.listPrice,
            };
          }));
          if (cancelled) return;

          renderPerListingStackStyle(canvas, {
            listings: listingsLoaded, logoImg, headshotImg, colors,
            label: overlay.label || "",
          });
          styleName = "PER_LISTING_STACK";
        } else
        // ─── MULTI-LISTING COLLAGE PATH ───
        if (overlay.isMulti && Array.isArray(overlay.listings) && overlay.listings.length > 1) {
          const loadImg = (src) => new Promise((resolve) => {
            if (!src) return resolve(null);
            const im = new Image();
            im.crossOrigin = "anonymous";
            im.onload = () => resolve(im);
            im.onerror = () => resolve(null);
            im.src = src;
          });
          // Load cover + 1 extra per listing. Prefer the picker's choice when
          // present; else the backend's default (extraPhotos[0]). When both
          // listings yield a usable extra, renderCollageStyle lays out a 2x2
          // grid instead of leaving the bottom half as navy padding.
          const perListingImgs = await Promise.all(overlay.listings.map(async (l, lIdx) => {
            const extraUrl = (collagePicks && collagePicks[lIdx])
              || (l.extraPhotos && l.extraPhotos[0])
              || null;
            const [cover, extra] = await Promise.all([
              loadImg(l.sourceUrl),
              loadImg(extraUrl),
            ]);
            return { cover, extra };
          }));
          if (cancelled) return;
          // Keep the covers-only array for the ≥3 branch (unchanged behavior)
          const imgs = perListingImgs.map(p => p.cover).filter(Boolean);
          const extraImgs = perListingImgs.map(p => p.extra); // may contain null

          renderCollageStyle(canvas, {
            imgs, extraImgs, listings: overlay.listings, logoImg, headshotImg, colors,
            label: overlay.label || "",
          });
          styleName = "COLLAGE";
        } else if (overlay.isUploaded) {
          // ─── UPLOADED-PHOTO PATH ───
          // Jesse attached his own photo. No listing info to display.
          // Pick between CLEAN and MAGAZINE (both work well with no address/specs).
          const img = new Image();
          // Data URLs don't need crossOrigin; a regular URL would.
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error("Could not load uploaded photo"));
            img.src = overlay.sourceUrl;
          });
          if (cancelled) return;

          const payload = {
            img, logoImg, headshotImg, colors,
            label: overlay.label || "",
            subtitle: overlay.subtitle || "",
            addrLine: "", specLine: "",
            hasInfo: false,
          };

          const styles = overlay.label
            ? ["CLEAN", "MAGAZINE", "SPLIT_BANNER", "MINIMAL", "FILM_STRIP"]
            : ["UPLOADED_PLAIN"];
          styleName = styles[Math.floor(Math.random() * styles.length)];

          if (styleName === "CLEAN") renderCleanStyle(canvas, payload);
          else if (styleName === "MAGAZINE") renderMagazineStyle(canvas, payload);
          else if (styleName === "SPLIT_BANNER") renderSplitBannerStyle(canvas, payload);
          else if (styleName === "MINIMAL") renderMinimalLuxuryStyle(canvas, payload);
          else if (styleName === "FILM_STRIP") renderFilmStripStyle(canvas, payload);
          else renderUploadedPlainStyle(canvas, payload);

          // Also render the Instagram Story (9:16) companion for uploaded photos
          const storyCanvas = document.createElement("canvas");
          renderStoryStyle(storyCanvas, payload);
          if (!cancelled) setStoryDataUrl(storyCanvas.toDataURL("image/jpeg", 0.92));
        } else {
          // ─── SINGLE-LISTING PATH ───
          const img = new Image();
          img.crossOrigin = "anonymous";
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error("Could not load photo"));
            img.src = overlay.sourceUrl;
          });
          if (cancelled) return;

          const listing = overlay.listing || {};
          const addrLine = [listing.address, listing.city, listing.state].filter(Boolean).join(", ");
          const specParts = [];
          if (listing.beds) specParts.push(`${listing.beds} BD`);
          if (listing.baths) specParts.push(`${listing.baths} BA`);
          if (listing.sqft) specParts.push(`${Number(listing.sqft).toLocaleString()} SQFT`);
          // Vacant land / lot listings: show lot size when there are no beds/baths/sqft
          if (specParts.length === 0 && listing.lotSize) specParts.push(String(listing.lotSize).toUpperCase());
          const specLine = specParts.join("  •  ");

          const payload = {
            img, logoImg, headshotImg, colors,
            label: overlay.label || "",
            subtitle: overlay.subtitle || "",
            addrLine, specLine,
            hasInfo: !!(addrLine || specLine),
          };

          const styles = ["CLEAN", "SIDE_PANEL", "MAGAZINE", "SPLIT_BANNER", "MINIMAL", "FILM_STRIP"];
          styleName = styles[Math.floor(Math.random() * styles.length)];

          if (styleName === "CLEAN") renderCleanStyle(canvas, payload);
          else if (styleName === "SIDE_PANEL") renderSidePanelStyle(canvas, payload);
          else if (styleName === "MAGAZINE") renderMagazineStyle(canvas, payload);
          else if (styleName === "SPLIT_BANNER") renderSplitBannerStyle(canvas, payload);
          else if (styleName === "MINIMAL") renderMinimalLuxuryStyle(canvas, payload);
          else renderFilmStripStyle(canvas, payload);

          // Also render the Instagram Story (9:16) companion
          const storyCanvas = document.createElement("canvas");
          renderStoryStyle(storyCanvas, payload);
          if (!cancelled) setStoryDataUrl(storyCanvas.toDataURL("image/jpeg", 0.92));
        }

        const out = canvas.toDataURL("image/jpeg", 0.92);
        if (!cancelled) {
          setDataUrl(out);
          setStyleUsed(styleName);
          setRendering(false);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e.message || "Rendering failed");
          setRendering(false);
        }
      }
    };

    render();
    return () => { cancelled = true; };
  }, [overlay, renderNonce, tourSelectedUrls, stackPicks, collagePicks]);

  if (!overlay) return null;

  const C = {
    red: "#C8102E", redDark: "#A00D25", line: "#E4DCCB", taupe: "#8A7E6B",
  };

  // Friendly label for the style that was rolled
  const styleLabels = {
    CLEAN: "Clean Classic",
    SIDE_PANEL: "Bold Side Panel",
    MAGAZINE: "Magazine Feature",
    SPLIT_BANNER: "Split Banner",
    MINIMAL: "Minimal Luxury",
    FILM_STRIP: "Film Strip",
    COLLAGE: "Multi-Listing Collage",
    PHOTO_TOUR: "Photo Tour",
    PER_LISTING_STACK: "Per-Listing Stack",
    UPLOADED_PLAIN: "Branded Photo",
    TESTIMONIAL: "Client Testimonial",
  };
  // "Try another style" doesn't apply to collages, photo tours, testimonials,
  // or label-free uploads (each has only one layout).
  const canReroll = styleUsed !== "COLLAGE" && styleUsed !== "PHOTO_TOUR"
    && styleUsed !== "UPLOADED_PLAIN" && styleUsed !== "TESTIMONIAL"
    && styleUsed !== "PER_LISTING_STACK";

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${C.line}` }}>
      <div style={{ fontSize: 11, color: C.red, marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 700 }}>
        ✨ Branded graphic{styleUsed && !rendering ? ` — ${styleLabels[styleUsed] || styleUsed}` : ""}
      </div>
      {rendering && (
        <div style={{ padding: 20, color: C.taupe, fontStyle: "italic", textAlign: "center", border: `1px dashed ${C.line}`, borderRadius: 8 }}>
          Rendering branded graphic…
        </div>
      )}
      {error && (
        <div style={{ padding: 10, color: C.redDark, fontSize: 12 }}>
          Couldn't render graphic: {error}
        </div>
      )}
      {dataUrl && (
        <div style={{ maxWidth: 420 }}>
          <div style={{ display: "inline-block", borderRadius: 8, overflow: "hidden", border: `2px solid ${C.red}`, maxWidth: 420 }}>
            <img src={dataUrl} alt="Branded listing graphic" style={{ width: "100%", height: "auto", display: "block" }} />
            <a href={dataUrl} download={`${(overlay.template || "branded").toLowerCase()}-${(styleUsed || "").toLowerCase()}.jpg`}
               style={{ display: "block", padding: "8px 10px", background: C.red, color: "#fff", fontSize: 12, textAlign: "center", textDecoration: "none", fontWeight: 600 }}>
              Download graphic (feed)
            </a>
            {storyDataUrl && (
              <a href={storyDataUrl} download={`${(overlay.template || "branded").toLowerCase()}-story.jpg`}
                 style={{ display: "block", padding: "8px 10px", background: "#1A2C47", color: "#fff", fontSize: 12, textAlign: "center", textDecoration: "none", fontWeight: 600, borderTop: "1px solid rgba(255,255,255,0.15)" }}>
                📱 Download for Story (9:16)
              </a>
            )}
          </div>
          {canReroll && (
            <button
              onClick={() => setRenderNonce(n => n + 1)}
              style={{
                display: "block", marginTop: 6, padding: "6px 12px",
                background: "transparent", border: `1px solid ${C.line}`,
                borderRadius: 6, color: "var(--ink)", fontSize: 12,
                cursor: "pointer", width: "100%", textAlign: "center",
              }}>
              ↻ Try another style
            </button>
          )}
        </div>
      )}
      {collagePicks && overlay.isMulti && !overlay.isPerListingStack
        && Array.isArray(overlay.listings) && overlay.listings.length === 2 && (
        <div style={{ marginTop: 12, padding: "10px 12px", background: "#FBF9F4", border: `1px solid ${C.line}`, borderRadius: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontSize: 11, color: C.taupe, textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 700 }}>
              Pick the 2nd photo for each listing
            </div>
            <button
              onClick={resetCollagePicks}
              style={{ padding: "4px 10px", background: "transparent", border: `1px solid ${C.line}`, borderRadius: 6, color: C.taupe, fontSize: 11, cursor: "pointer" }}
              title="Reset to upload-order default">
              ↺ Reset
            </button>
          </div>
          {overlay.listings.map((l, lIdx) => {
            const picked = collagePicks[lIdx];
            const available = (l.allPhotos && l.allPhotos.length > 0)
              ? l.allPhotos
              : (l.extraPhotos || []);
            return (
              <div key={l.id || lIdx} style={{ marginBottom: lIdx === 0 ? 14 : 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink)", marginBottom: 6 }}>
                  {l.address || `Listing ${lIdx + 1}`}
                  <span style={{ fontWeight: 400, color: C.taupe, marginLeft: 8 }}>
                    — tap a thumbnail to show it in the bottom row
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {available.length === 0 && (
                    <div style={{ fontSize: 11, color: C.taupe, fontStyle: "italic" }}>
                      No non-cover photos uploaded for this listing.
                    </div>
                  )}
                  {available.map((url, pIdx) => {
                    const isPicked = url === picked;
                    return (
                      <button
                        key={url}
                        onClick={() => setCollagePick(lIdx, url)}
                        style={{
                          position: "relative", width: 68, height: 68,
                          borderRadius: 6, overflow: "hidden",
                          border: isPicked ? `3px solid ${C.red}` : `2px solid ${C.line}`,
                          padding: 0, cursor: "pointer", background: "transparent",
                          opacity: isPicked ? 1 : 0.6,
                        }}
                        title={isPicked ? "Currently selected" : "Tap to use this photo"}>
                        <img src={url} alt={`photo ${pIdx + 1}`}
                             style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                        {isPicked && (
                          <div style={{
                            position: "absolute", top: 2, right: 2,
                            width: 20, height: 20, borderRadius: "50%",
                            background: C.red, color: "#fff", fontSize: 11, fontWeight: 700,
                            display: "flex", alignItems: "center", justifyContent: "center",
                            boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                          }}>✓</div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div style={{ fontSize: 11, color: C.taupe, marginTop: 10, fontStyle: "italic" }}>
            The post rebuilds automatically. To show more than one extra photo per listing, ask: "add a kitchen and living room for 1745 23rd and a kitchen and bedroom for 256 28th."
          </div>
        </div>
      )}
      {overlay.isPerListingStack && Array.isArray(overlay.listings) && overlay.listings.length === 2 && stackPicks && (
        <div style={{ marginTop: 12, padding: "10px 12px", background: "#FBF9F4", border: `1px solid ${C.line}`, borderRadius: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontSize: 11, color: C.taupe, textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 700 }}>
              Pick which 2 photos go under each listing
            </div>
            <button
              onClick={resetStackPicks}
              style={{ padding: "4px 10px", background: "transparent", border: `1px solid ${C.line}`, borderRadius: 6, color: C.taupe, fontSize: 11, cursor: "pointer" }}
              title="Reset to upload-order default">
              ↺ Reset
            </button>
          </div>
          {overlay.listings.map((l, lIdx) => {
            const picks = stackPicks[lIdx] || [];
            const available = (l.allPhotos && l.allPhotos.length > 0)
              ? l.allPhotos
              : (l.extraPhotos || []);
            return (
              <div key={l.id || lIdx} style={{ marginBottom: lIdx === 0 ? 14 : 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink)", marginBottom: 6 }}>
                  {l.address || `Listing ${lIdx + 1}`}
                  <span style={{ fontWeight: 400, color: C.taupe, marginLeft: 8 }}>
                    — {picks.length} of 2 picked
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {available.length === 0 && (
                    <div style={{ fontSize: 11, color: C.taupe, fontStyle: "italic" }}>
                      No non-cover photos uploaded for this listing.
                    </div>
                  )}
                  {available.map((url, pIdx) => {
                    const slotIdx = picks.indexOf(url);
                    const isPicked = slotIdx >= 0;
                    return (
                      <button
                        key={url}
                        onClick={() => toggleStackPick(lIdx, url)}
                        style={{
                          position: "relative", width: 68, height: 68,
                          borderRadius: 6, overflow: "hidden",
                          border: isPicked ? `3px solid ${C.red}` : `2px solid ${C.line}`,
                          padding: 0, cursor: "pointer", background: "transparent",
                          opacity: isPicked ? 1 : 0.6,
                        }}
                        title={isPicked ? `In slot ${slotIdx + 1} — tap to remove` : "Tap to use this photo"}>
                        <img src={url} alt={`photo ${pIdx + 1}`}
                             style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                        {isPicked && (
                          <div style={{
                            position: "absolute", top: 2, right: 2,
                            width: 20, height: 20, borderRadius: "50%",
                            background: C.red, color: "#fff", fontSize: 11, fontWeight: 700,
                            display: "flex", alignItems: "center", justifyContent: "center",
                            boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                          }}>{slotIdx + 1}</div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div style={{ fontSize: 11, color: C.taupe, marginTop: 10, fontStyle: "italic" }}>
            Slot 1 = bottom-left photo under the cover. Slot 2 = bottom-right. Tap a thumbnail to pick, tap again to remove. The post rebuilds automatically.
          </div>
        </div>
      )}
      {overlay.isTour && Array.isArray(overlay.tourPhotos) && overlay.tourPhotos.length >= 2 && tourSelectedUrls && (
        <div style={{ marginTop: 12, padding: "10px 12px", background: C.card ? C.card : "#FBF9F4", border: `1px solid ${C.line}`, borderRadius: 8 }}>
          <div style={{ fontSize: 11, color: C.taupe, marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 700 }}>
            Pick photos for the tour — {tourSelectedUrls.size} of {overlay.tourPhotos.length} selected (min 2, max 6)
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {overlay.tourPhotos.map((p, i) => {
              const isSelected = tourSelectedUrls.has(p.url);
              const order = isSelected
                ? Array.from(tourSelectedUrls).indexOf(p.url) + 1
                : 0;
              return (
                <button
                  key={i}
                  onClick={() => toggleTourPhoto(p.url)}
                  style={{
                    position: "relative", width: 72, height: 72,
                    borderRadius: 6, overflow: "hidden",
                    border: isSelected ? `3px solid ${C.red}` : `2px solid ${C.line}`,
                    padding: 0, cursor: "pointer", background: "transparent",
                    opacity: isSelected ? 1 : 0.55,
                  }}
                  title={isSelected ? "Click to remove from tour" : "Click to add to tour"}>
                  <img src={p.url} alt={`photo ${i + 1}`}
                       style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  {isSelected && (
                    <div style={{
                      position: "absolute", top: 2, right: 2,
                      width: 22, height: 22, borderRadius: "50%",
                      background: C.red, color: "#fff", fontSize: 12, fontWeight: 700,
                      display: "flex", alignItems: "center", justifyContent: "center",
                      boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                    }}>{order}</div>
                  )}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: C.taupe, marginTop: 8, fontStyle: "italic" }}>
            Tap a photo to add or remove. The number shows its position in the tour (1 = first/biggest). Changes rebuild the tour automatically.
          </div>
        </div>
      )}
      <canvas ref={canvasRef} style={{ display: "none" }} />
    </div>
  );
}

function SocialMediaTab({ transactions = [], isCloud = false }) {
  // Chat interface for Jesse's social media posts. Each message is sent to
  // /api/social-generate with mode="chat" along with the running conversation.
  // Phase A: text-only generation. Phases B+ will add listing lookup, photos,
  // image overlays, iteration logic, and photo upload.
  // Chat persistence — messages are kept in localStorage so switching away
  // from the Social Media tab (or refreshing) doesn't wipe the conversation.
  // Only cleared when the user clicks "+ New chat".
  const CHAT_STORAGE_KEY = "jct_social_chat_v1";
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem(CHAT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return [];
  });
  // Persist whenever messages change (debounced via effect)
  useEffect(() => {
    try {
      if (messages.length === 0) {
        localStorage.removeItem(CHAT_STORAGE_KEY);
      } else {
        localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages));
      }
    } catch (e) {}
  }, [messages]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [showOverlayHints, setShowOverlayHints] = useState(false);
  // Phase F: uploaded-photo mode. Jesse can attach a photo (team event,
  // celebration, hiring post, etc.) and get a branded graphic back without
  // a listing. We keep the full data URL in memory for this send only; it
  // isn't persisted to localStorage (would blow up the quota) and clears
  // after send.
  const [uploadedPhoto, setUploadedPhoto] = useState("");
  const [uploadedPhotoName, setUploadedPhotoName] = useState("");
  const fileInputRef = useRef(null);
  const scrollRef = useRef(null);

  function handlePhotoPick(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    // Guard against unreasonable sizes (>14MB raw ~= ~18MB base64 which
    // exceeds our serverless body limit).
    if (file.size > 14 * 1024 * 1024) {
      setError("That photo is too large — please pick one under 14MB.");
      e.target.value = "";
      return;
    }
    if (!/^image\//.test(file.type)) {
      setError("Please pick an image file (JPG or PNG).");
      e.target.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setUploadedPhoto(reader.result);
      setUploadedPhotoName(file.name || "photo");
      setError("");
    };
    reader.onerror = () => setError("Couldn't read that file — try another photo.");
    reader.readAsDataURL(file);
    // Reset so the same file can be re-picked after clearing
    e.target.value = "";
  }

  function clearUploadedPhoto() {
    setUploadedPhoto("");
    setUploadedPhotoName("");
  }

  // Brand palette
  const C = {
    cream: "#F5F1E8", card: "#FBF9F4", taupe: "#8A7E6B",
    taupeLight: "#D8CFBE", charcoal: "#2E2B26", ink: "#4A453D",
    red: "#C8102E", redDark: "#A00D25", line: "#E4DCCB",
  };
  const serif = "Cambria, Georgia, \'Times New Roman\', serif";

  // Count active listings for the welcome state
  const activeListings = useMemo(
    () => (transactions || []).filter(t => t.type === "listing" && isActiveStage(t)),
    [transactions]
  );

  // Keep view pinned to the latest message
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  async function send() {
    const text = input.trim();
    if (!text || loading) return;
    setError("");
    setInput("");

    // Snapshot the uploaded photo so clearing state right away doesn't
    // kill this send, and so the next send doesn't accidentally reuse it.
    const photoForSend = uploadedPhoto;
    const photoNameForSend = uploadedPhotoName;
    clearUploadedPhoto();

    const userMsg = {
      id: newId(),
      role: "user",
      content: text,
      // Flag the user bubble so it can show "📎 photo.jpg" without
      // persisting the full data URL to localStorage.
      hasUpload: !!photoForSend,
      uploadName: photoNameForSend || "",
      ts: Date.now(),
    };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setLoading(true);

    try {
      // Send listing summary with every message so the backend can look up
      // listings by address when the user mentions one. Keeps the payload small.
      const listingContext = activeListings.map(t => ({
        id: t.id,
        address: t.address || "",
        city: t.city || "",
        state: t.state || "",
        listPrice: t.listPrice || t.price || "",
        beds: t.beds, baths: t.baths, sqft: t.sqft,
        propertyWebsite: t.propertyWebsite || "",
        lotSize: t.lotSize || "",
        hasNwmls: (t.documents || []).some(d => d.section === "nwmls"),
        photoCount: (t.documents || []).filter(d => d.section === "photo").length,
        // Phase B: send NWMLS printout doc IDs so backend can fetch the PDF
        // when Jesse mentions this listing
        nwmlsDocIds: (t.documents || []).filter(d => d.section === "nwmls").map(d => d.id),
        // Phase C: send photo doc IDs + cover for photo attachments
        photoDocIds: (t.documents || []).filter(d => d.section === "photo").map(d => d.id),
        coverPhotoId: ((t.documents || []).find(d => d.section === "photo" && d.isCover) || {}).id || null,
      }));

      // Find the most recent assistant message with an overlay, and pass its
      // listing IDs AND its template/label so follow-ups ("add kitchen photo",
      // "only 3", "swap the opening") can keep working against the same
      // listings AND keep the same PRICE REDUCED / SOLD / etc. branding
      // instead of defaulting back to NEW LISTING when the follow-up has no
      // trigger word.
      const lastOverlayMsg = [...messages].reverse().find(m => m.role === "assistant" && m.overlay);
      const priorListingIds = [];
      let priorTemplate;
      let priorLabel;
      if (lastOverlayMsg && lastOverlayMsg.overlay) {
        const ol = lastOverlayMsg.overlay;
        if (Array.isArray(ol.listings)) {
          for (const l of ol.listings) if (l && l.id) priorListingIds.push(l.id);
        }
        if (priorListingIds.length === 0 && ol.listing && ol.listing.id) {
          priorListingIds.push(ol.listing.id);
        }
        if (ol.template) priorTemplate = ol.template;
        if (ol.label) priorLabel = ol.label;
      }

      const res = await fetch("/api/social-generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "chat",
          messages: nextMessages.map(m => ({ role: m.role, content: m.content })),
          activeListings: listingContext,
          uploadedPhoto: photoForSend || undefined,
          priorListingIds: priorListingIds.length > 0 ? priorListingIds : undefined,
          priorTemplate,
          priorLabel,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Generation failed");

      const assistantMsg = {
        id: newId(),
        role: "assistant",
        content: data.post || data.reply || "",
        photos: Array.isArray(data.photos) ? data.photos : [],
        overlay: data.overlay || null,
        _debug: data._debug || null, // Diagnostic info — shown as a small box
        ts: Date.now(),
      };
      setMessages(prev => [...prev, assistantMsg]);
    } catch (e) {
      setError(e.message || "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  async function copyMessage(msg) {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId(""), 1600);
    } catch {
      setError("Copy failed \u2014 select the text and copy manually.");
    }
  }

  function clearChat() {
    if (messages.length === 0) return;
    if (!confirm("Start a new chat? Current conversation will be cleared.")) return;
    setMessages([]);
    setError("");
  }

  const s = {
    wrap: { fontFamily: serif, color: C.charcoal, background: C.cream, padding: "20px", borderRadius: 14, maxWidth: 820, margin: "0 auto", display: "flex", flexDirection: "column", height: "calc(100vh - 160px)", minHeight: 500 },
    header: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, flexShrink: 0 },
    title: { fontSize: 22, margin: 0, fontWeight: 500 },
    newBtn: { padding: "6px 12px", borderRadius: 6, border: `1px solid ${C.line}`, background: C.card, color: C.ink, fontFamily: serif, fontSize: 13, cursor: "pointer" },
    history: { flex: 1, overflowY: "auto", padding: "8px 4px", display: "flex", flexDirection: "column", gap: 14 },
    msgRow: (isUser) => ({ display: "flex", justifyContent: isUser ? "flex-end" : "flex-start" }),
    userBubble: { maxWidth: "80%", padding: "10px 14px", background: C.charcoal, color: C.cream, borderRadius: 14, borderBottomRightRadius: 4, fontSize: 15, lineHeight: 1.45, whiteSpace: "pre-wrap", wordBreak: "break-word" },
    aiBubble: { maxWidth: "88%", padding: "12px 16px", background: C.card, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 14, borderBottomLeftRadius: 4, fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" },
    aiActions: { display: "flex", gap: 8, marginTop: 10, paddingTop: 8, borderTop: `1px solid ${C.line}` },
    smallBtn: { padding: "4px 10px", border: `1px solid ${C.line}`, background: "#fff", color: C.ink, borderRadius: 4, fontFamily: serif, fontSize: 12, cursor: "pointer" },
    loadingBubble: { display: "inline-flex", gap: 4, padding: "12px 16px", background: C.card, color: C.taupe, border: `1px solid ${C.line}`, borderRadius: 14, borderBottomLeftRadius: 4, fontSize: 14, fontStyle: "italic" },
    inputRow: { marginTop: 12, display: "flex", gap: 8, flexShrink: 0 },
    input: { flex: 1, padding: "12px 14px", border: `1px solid ${C.line}`, borderRadius: 10, background: "#fff", fontFamily: serif, fontSize: 15, color: C.ink, resize: "none", minHeight: 48, maxHeight: 160 },
    sendBtn: { padding: "0 20px", border: "none", borderRadius: 10, background: C.red, color: "#fff", fontFamily: serif, fontSize: 15, cursor: loading ? "default" : "pointer", opacity: loading ? 0.6 : 1, boxShadow: `0 2px 0 ${C.redDark}` },
    error: { background: "#FBEAEA", border: `1px solid ${C.red}`, color: C.redDark, padding: "8px 12px", borderRadius: 6, fontSize: 13, marginTop: 8 },
    welcome: { padding: "32px 20px", textAlign: "center", color: C.taupe, display: "flex", flexDirection: "column", alignItems: "center", gap: 16, justifyContent: "center", height: "100%" },
    welcomeTitle: { fontSize: 20, color: C.charcoal, margin: 0 },
    welcomeHint: { fontSize: 14, color: C.taupe, maxWidth: 460, lineHeight: 1.5 },
    exampleBtn: { padding: "8px 14px", border: `1px solid ${C.line}`, background: C.card, color: C.ink, borderRadius: 20, fontFamily: serif, fontSize: 13, cursor: "pointer", textAlign: "left" },
    exampleGrid: { display: "flex", flexDirection: "column", gap: 8, maxWidth: 460, width: "100%" },
  };

  const examples = [
    "Create me a social media post for a general real estate update",
    "Write a Monday morning motivational post for buyers",
    "Draft a post about why fall is a great time to list",
    activeListings.length > 0
      ? `Create me a social media post for ${activeListings[0].address || "my active listing"}`
      : "Suggest a post idea for this week",
  ];

  function pickExample(text) {
    setInput(text);
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <h1 style={s.title}>Social Media</h1>
        {messages.length > 0 && (
          <button style={s.newBtn} onClick={clearChat}>+ New chat</button>
        )}
      </div>

      <div style={s.history} ref={scrollRef}>
        {messages.length === 0 ? (
          <div style={s.welcome}>
            <h2 style={s.welcomeTitle}>What should we post about?</h2>
            <p style={s.welcomeHint}>
              Just tell me what you want \u2014 like you would in a text message.
              {activeListings.length > 0 && ` I can see your ${activeListings.length} active listing${activeListings.length === 1 ? "" : "s"} and will pull their details when you mention them.`}
            </p>
            <p style={{ ...s.welcomeHint, fontSize: 12, fontStyle: "italic" }}>
              Tap the \ud83d\udcce to attach your own photo for a non-listing post \u2014 team event, closing celebration, hiring, etc.
            </p>
            <div style={s.exampleGrid}>
              {examples.map((ex, i) => (
                <button key={i} style={s.exampleBtn} onClick={() => pickExample(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map(m => (
            <div key={m.id} style={s.msgRow(m.role === "user")}>
              {m.role === "user" ? (
                <div style={s.userBubble}>
                  {m.hasUpload && (
                    <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 6, display: "flex", alignItems: "center", gap: 4 }}>
                      <span>📎</span>
                      <span style={{ fontStyle: "italic" }}>{m.uploadName || "attached photo"}</span>
                    </div>
                  )}
                  {m.content}
                </div>
              ) : (
                <div style={s.aiBubble}>
                  {m.content}
                  {m._debug && (
                    <div style={{
                      marginTop: 10, padding: "8px 10px",
                      background: "#F5F0E6", border: "1px dashed #D8CFBE",
                      borderRadius: 6, fontSize: 11, color: "#8A7E6B",
                      fontFamily: "monospace", lineHeight: 1.5,
                    }}>
                      <div style={{ fontWeight: 700, marginBottom: 4 }}>🔍 DEBUG</div>
                      <div>mentioned: {m._debug.mentionedCount} ({(m._debug.mentionedAddresses || []).join(", ") || "none"})</div>
                      <div>photos fetched: {m._debug.photosFetched}</div>
                      <div>overlay built: {String(m._debug.overlayBuilt)} ({m._debug.overlayTemplate || "none"})</div>
                      <div>active listings seen: {m._debug.activeListingsSeen} ({m._debug.activeListingsWithPhotos} with photos)</div>
                      <div style={{ marginTop: 4, wordBreak: "break-all" }}>all listings: {(m._debug.activeListingAddresses || []).join(" | ")}</div>
                    </div>
                  )}
                  {m.overlay && <BrandedOverlayGraphic overlay={m.overlay} />}
                  {Array.isArray(m.photos) && m.photos.length > 0 && (
                    <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${C.line}` }}>
                      <div style={{ fontSize: 11, color: C.taupe, marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.08em" }}>
                        \ud83d\udcf7 Raw photos from the listing{m.photos.length > 1 ? "s" : ""}
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        {m.photos.map((p, i) => (
                          <div key={i} style={{ position: "relative", width: 100, height: 100, borderRadius: 6, overflow: "hidden", border: `1px solid ${C.line}` }}>
                            <img src={p.url} alt={p.address || "listing photo"} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                            <a href={p.url} download={`photo-${i + 1}.jpg`} target="_blank" rel="noopener noreferrer"
                               style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: "4px 6px", background: "rgba(0,0,0,0.6)", color: "#fff", fontSize: 10, textAlign: "center", textDecoration: "none" }}>
                              Download
                            </a>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div style={s.aiActions}>
                    <button style={s.smallBtn} onClick={() => copyMessage(m)}>
                      {copiedId === m.id ? "\u2713 Copied" : "Copy post"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
        {loading && (
          <div style={s.msgRow(false)}>
            <div style={s.loadingBubble}>Writing\u2026</div>
          </div>
        )}
      </div>

      {error && <div style={s.error}>{error}</div>}

      <div style={{ marginTop: 8, flexShrink: 0 }}>
        <button
          onClick={() => setShowOverlayHints(v => !v)}
          style={{
            background: "transparent", border: "none", color: C.taupe,
            fontFamily: serif, fontSize: 12, cursor: "pointer", padding: "4px 0",
            textDecoration: "underline", textUnderlineOffset: 3,
          }}>
          {showOverlayHints ? "Hide" : "Show"} branded graphic trigger words
        </button>
        {showOverlayHints && (
          <div style={{
            marginTop: 6, padding: "10px 12px",
            background: C.card, border: `1px solid ${C.line}`, borderRadius: 8,
            fontSize: 12, color: C.ink, lineHeight: 1.6,
          }}>
            <div style={{ fontWeight: 700, marginBottom: 6, color: C.charcoal }}>
              Include any of these phrases in your message to get a matching branded graphic:
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "4px 12px" }}>
              <div style={{ fontWeight: 600 }}>JUST LISTED:</div>
              <div>"just listed" / "new listing"</div>
              <div style={{ fontWeight: 600 }}>PRICE DROP:</div>
              <div>"price drop" / "price reduced" / "price reduction" / "price cut" / "lower price" / "new price" (add "now $450,000" to show the new price)</div>
              <div style={{ fontWeight: 600 }}>PRICE IMPROVEMENT:</div>
              <div>"price improvement"</div>
              <div style={{ fontWeight: 600 }}>OPEN HOUSE:</div>
              <div>"open house" (add day/time like "Saturday 1-3pm" to show it)</div>
              <div style={{ fontWeight: 600 }}>COMING SOON:</div>
              <div>"coming soon"</div>
              <div style={{ fontWeight: 600 }}>PENDING:</div>
              <div>"pending"</div>
              <div style={{ fontWeight: 600 }}>UNDER CONTRACT:</div>
              <div>"under contract"</div>
              <div style={{ fontWeight: 600 }}>SOLD:</div>
              <div>"sold"</div>
              <div style={{ fontWeight: 600 }}>JUST SOLD:</div>
              <div>"just sold"</div>
              <div style={{ fontWeight: 600 }}>PHOTO TOUR:</div>
              <div>"photo tour" / "photo gallery" / "interior photos" / "more photos" (combine with a listing address — shows up to 6 photos of that home in one branded grid)</div>
              <div style={{ fontWeight: 600 }}>TESTIMONIAL:</div>
              <div>"testimonial from the Jones family: &quot;quote here&quot;" (produces a quote card with 5 stars + attribution; attach a client photo with 📎 for a circular avatar)</div>
            </div>
          </div>
        )}
      </div>

      {uploadedPhoto && (
        <div style={{
          marginTop: 8, padding: "6px 10px", background: C.card,
          border: `1px solid ${C.line}`, borderRadius: 8, flexShrink: 0,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <img
            src={uploadedPhoto}
            alt="upload preview"
            style={{ width: 36, height: 36, objectFit: "cover", borderRadius: 4, border: `1px solid ${C.line}` }}
          />
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              \ud83d\udcce {uploadedPhotoName || "photo"}
            </div>
            <div style={{ fontSize: 11, color: C.taupe }}>
              Will be used as the base image for your post
            </div>
          </div>
          <button
            onClick={clearUploadedPhoto}
            style={{
              padding: "4px 10px", border: `1px solid ${C.line}`, background: "#fff",
              color: C.ink, borderRadius: 4, fontFamily: serif, fontSize: 12, cursor: "pointer",
            }}>
            Remove
          </button>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handlePhotoPick}
        style={{ display: "none" }}
      />
      <div style={s.inputRow}>
        <button
          onClick={() => fileInputRef.current && fileInputRef.current.click()}
          disabled={loading}
          title="Attach a photo for a non-listing post (team event, celebration, hiring, etc.)"
          style={{
            padding: "0 12px", border: `1px solid ${C.line}`,
            borderRadius: 10, background: uploadedPhoto ? C.red : C.card,
            color: uploadedPhoto ? "#fff" : C.ink,
            fontFamily: serif, fontSize: 18, cursor: loading ? "default" : "pointer",
            minWidth: 48, display: "flex", alignItems: "center", justifyContent: "center",
          }}>
          \ud83d\udcce
        </button>
        <textarea
          style={s.input}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={uploadedPhoto
            ? "e.g. \"team happy hour post\" or \"we're hiring\" (your uploaded photo will be branded)\u2026"
            : (activeListings.length > 0
              ? "e.g. \"create a just-listed post for 1745 23rd\" or \"write a market update\"\u2026"
              : "e.g. \"write a market update post\"\u2026")}
          rows={1}
        />
        <button style={s.sendBtn} onClick={send} disabled={loading || !input.trim()}>
          {loading ? "\u2026" : "Send"}
        </button>
      </div>
    </div>
  );
}

const styles = {
  app: { minHeight: "100vh", background: "var(--paper)", color: "var(--ink)", fontFamily: "var(--font-body)", fontSize: 14, lineHeight: 1.5 },
  header: { borderBottom: "1px solid var(--ink-line)", background: "var(--paper)", position: "sticky", top: 0, zIndex: 10, backdropFilter: "blur(8px)" },
  headerInner: { maxWidth: 1280, margin: "0 auto", padding: "28px 32px 20px", display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 24, flexWrap: "wrap" },
  eyebrow: { fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ink-soft)", fontWeight: 500, marginBottom: 4 },
  title: { fontFamily: "var(--font-display)", fontSize: 42, fontWeight: 400, margin: 0, letterSpacing: "-0.02em", fontVariationSettings: "'opsz' 144" },
  headerActions: { display: "flex", gap: 10 },
  nav: { maxWidth: 1280, margin: "0 auto", padding: "0 32px", display: "flex", gap: 4 },
  navTab: { display: "flex", alignItems: "center", gap: 8, padding: "12px 16px", background: "transparent", border: "none", borderBottom: "2px solid transparent", color: "var(--ink-soft)", fontSize: 14, fontWeight: 500, marginBottom: -1, transition: "color 0.15s, border-color 0.15s" },
  navTabActive: { color: "var(--ink)", borderBottomColor: "var(--ink)" },
  tabCount: { fontSize: 11, background: "var(--ink-line)", color: "var(--ink)", padding: "1px 7px", borderRadius: 8, fontWeight: 600 },
  main: { maxWidth: 1280, margin: "0 auto", padding: "32px" },

  searchBar: { display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, marginBottom: 24 },
  searchInput: { flex: 1, border: "none", background: "transparent", fontSize: 14, color: "var(--ink)", outline: "none" },

  // Stats
  statsRow: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 },
  statCard: { padding: "22px 24px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 14 },
  statCardAccent: { background: "var(--ink)", border: "1px solid var(--ink)" },
  statLabel: { fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", fontWeight: 500 },
  statValue: { fontFamily: "var(--font-display)", fontSize: 36, fontWeight: 400, marginTop: 6, letterSpacing: "-0.02em", fontVariantNumeric: "tabular-nums" },

  sectionTitle: { fontFamily: "var(--font-display)", fontSize: 22, fontWeight: 400, margin: "0 0 16px 0", display: "flex", alignItems: "center", gap: 10, color: "var(--ink)" },

  // Deadlines
  deadlineList: { display: "flex", flexDirection: "column", gap: 1, background: "var(--ink-line)", border: "1px solid var(--ink-line)", borderRadius: 12, overflow: "hidden" },
  deadlineRow: { display: "flex", alignItems: "center", gap: 14, padding: "14px 18px", background: "var(--paper)", border: "none", width: "100%", textAlign: "left", transition: "background 0.15s" },
  daysPill: { padding: "5px 10px", borderRadius: 6, fontSize: 12, fontWeight: 600, fontVariantNumeric: "tabular-nums", minWidth: 60, textAlign: "center" },
  emptyHint: { padding: "32px", background: "var(--paper-soft)", border: "1px dashed var(--ink-line)", borderRadius: 12, textAlign: "center", color: "var(--ink-soft)", fontSize: 14 },

  // Cards
  cardGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 16 },
  card: { padding: "20px 22px", background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 14, textAlign: "left", transition: "all 0.2s", cursor: "pointer" },
  cardHeader: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 },
  typePill: { fontSize: 10, fontWeight: 600, padding: "4px 9px", borderRadius: 4, letterSpacing: "0.08em" },
  statusDot: { width: 10, height: 10, borderRadius: "50%" },
  cardAddress: { fontFamily: "var(--font-display)", fontSize: 19, fontWeight: 500, color: "var(--ink)", lineHeight: 1.25, marginBottom: 2, letterSpacing: "-0.01em" },
  cardCity: { fontSize: 13, color: "var(--ink-soft)", marginBottom: 14 },
  cardRow: { display: "flex", justifyContent: "space-between", fontSize: 13, padding: "6px 0", borderTop: "1px solid var(--ink-line)" },
  progressTrack: { height: 4, background: "var(--ink-line)", borderRadius: 2, overflow: "hidden" },
  progressBar: { height: "100%", background: "var(--accent)", transition: "width 0.3s" },
  progressLabel: { display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--ink-soft)", marginTop: 6, letterSpacing: "0.02em" },

  welcomeCard: { padding: "60px 40px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 16, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center" },

  // Buttons
  btn: { display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 16px", borderRadius: 8, fontSize: 13, fontWeight: 500, border: "1px solid transparent", transition: "all 0.15s" },
  btnPrimary: { background: "var(--ink)", color: "var(--paper)", borderColor: "var(--ink)" },
  btnGhost:   { background: "transparent", color: "var(--ink)", borderColor: "var(--ink-line)" },
  btnDanger:  { background: "transparent", color: "#a94d4d", borderColor: "var(--ink-line)" },
  iconBtn: { padding: 8, background: "transparent", border: "1px solid var(--ink-line)", borderRadius: 8, color: "var(--ink)", display: "inline-flex" },

  // Modal
  modalBackdrop: { position: "fixed", inset: 0, background: "rgba(29, 26, 22, 0.4)", backdropFilter: "blur(4px)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "40px 20px", overflowY: "auto", zIndex: 100, animation: "fadeIn 0.2s ease" },
  modal: { background: "var(--paper)", borderRadius: 16, border: "1px solid var(--ink-line)", maxWidth: 820, width: "100%", boxShadow: "0 20px 60px -10px rgba(0,0,0,0.3)", display: "flex", flexDirection: "column", maxHeight: "calc(100vh - 80px)", animation: "slideUp 0.25s ease" },
  modalHeader: { padding: "24px 28px", borderBottom: "1px solid var(--ink-line)", display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 },
  modalBody: { padding: "24px 28px", overflowY: "auto", flex: 1 },
  modalFooter: { padding: "16px 28px", borderTop: "1px solid var(--ink-line)", display: "flex", gap: 10, alignItems: "center" },

  // Forms
  formSectionTitle: { fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 12 },
  formGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 },
  field: { display: "flex", flexDirection: "column", gap: 6 },
  fieldLabel: { fontSize: 12, color: "var(--ink-soft)", fontWeight: 500 },
  input: { padding: "9px 12px", border: "1px solid var(--ink-line)", borderRadius: 8, background: "var(--paper)", fontSize: 14, color: "var(--ink)", transition: "border-color 0.15s", width: "100%" },

  // Milestones — detail view
  milestoneRow: { display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 8 },
  // Milestones — edit form
  milestoneRowEdit: { display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 12px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 8 },
  checkBtn: { background: "transparent", border: "none", padding: 0, display: "inline-flex", marginTop: 2 },
  addMilestoneRow: { display: "flex", gap: 10, alignItems: "center", marginTop: 4, padding: "10px 12px", background: "var(--paper)", border: "1px dashed var(--ink-line)", borderRadius: 8 },
  reminderInline: { display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--ink-soft)" },
  reminderInput: { width: 40, padding: "2px 6px", border: "1px solid var(--ink-line)", borderRadius: 4, background: "var(--paper)", fontSize: 11, color: "var(--ink)", textAlign: "center" },
  customTag: { fontSize: 9, fontWeight: 600, letterSpacing: "0.1em", marginLeft: 8, padding: "1px 5px", borderRadius: 3, background: "var(--accent-soft)", color: "var(--ink)", textTransform: "uppercase", verticalAlign: 1 },

  // Detail facts
  factGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12 },
  fact: { padding: "12px 14px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10 },
  factLabel: { display: "flex", alignItems: "center", gap: 6, fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-soft)", fontWeight: 500 },
  factValue: { fontFamily: "var(--font-display)", fontSize: 18, color: "var(--ink)", marginTop: 4, fontWeight: 500 },

  // Party cards
  partyGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 },
  partyCard: { padding: "14px 16px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10 },
  partyLabel: { fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ink-soft)", fontWeight: 600, marginBottom: 6 },
  partyName: { fontFamily: "var(--font-display)", fontSize: 17, fontWeight: 500, color: "var(--ink)", marginBottom: 8 },
  partyContacts: { display: "flex", flexDirection: "column", gap: 4 },
  partyLink: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-soft)", textDecoration: "none" },

  // Contact cards
  contactGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 },
  contactCard: { padding: "14px 16px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10 },
  contactHeader: { display: "flex", alignItems: "center", gap: 6, marginBottom: 8 },
  contactRoleLabel: { fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ink-soft)", fontWeight: 600 },
  contactName: { fontFamily: "var(--font-display)", fontSize: 16, fontWeight: 500, color: "var(--ink)" },
  contactCompany: { fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 },
  contactLinks: { display: "flex", flexDirection: "column", gap: 4, marginTop: 8 },
  contactLink: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-soft)", textDecoration: "none" },

  includedBlock: { padding: "12px 14px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, fontSize: 14, color: "var(--ink)" },
  notesBlock: { padding: "14px 16px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, fontSize: 14, lineHeight: 1.6, color: "var(--ink)", whiteSpace: "pre-wrap" },

  // Uploader
  uploadGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 },
  uploaderBox: { padding: "16px 18px", background: "linear-gradient(135deg, rgba(196, 96, 47, 0.06), rgba(196, 96, 47, 0.02))", border: "1px dashed var(--accent-soft)", borderRadius: 12 },
  betaTag: { fontSize: 9, fontWeight: 700, letterSpacing: "0.1em", padding: "2px 6px", borderRadius: 4, background: "var(--accent)", color: "var(--paper)" },
  parseError: { display: "flex", alignItems: "center", gap: 8, marginTop: 12, padding: "10px 12px", background: "rgba(169, 77, 77, 0.08)", border: "1px solid rgba(169, 77, 77, 0.25)", borderRadius: 8, color: "#a94d4d", fontSize: 13 },
  parseSuccess: { display: "flex", alignItems: "center", gap: 8, marginTop: 12, padding: "10px 12px", background: "rgba(123, 154, 90, 0.1)", border: "1px solid rgba(123, 154, 90, 0.3)", borderRadius: 8, color: "#5a7a3a", fontSize: 13 },

  // Urgent banner
  urgentBanner: { background: "linear-gradient(135deg, var(--ink) 0%, #283e5f 100%)", color: "var(--paper)", borderRadius: 16, padding: "20px 22px", marginBottom: 32, boxShadow: "0 4px 20px -4px rgba(196, 96, 47, 0.3)", border: "1px solid var(--accent)" },
  urgentHeader: { display: "flex", alignItems: "flex-start", gap: 12, color: "var(--accent-soft)", marginBottom: 16 },
  urgentList: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 },
  urgentItem: { background: "rgba(255, 255, 255, 0.08)", border: "1px solid rgba(255, 255, 255, 0.15)", borderRadius: 10, padding: "12px 14px", textAlign: "left", color: "var(--paper)", transition: "all 0.15s", minWidth: 0 },

  // ─── Quick Add FAB + Global Search ───────────────────────────────────────
  fab: { position: "fixed", bottom: 24, right: 24, width: 56, height: 56, borderRadius: "50%", background: "var(--accent)", color: "var(--paper)", border: "none", boxShadow: "0 8px 24px -6px rgba(196, 96, 47, 0.5)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", zIndex: 90, transition: "transform 0.15s, box-shadow 0.15s" },
  fabOpen: { transform: "rotate(45deg)", background: "var(--ink)" },
  fabBackdrop: { position: "fixed", inset: 0, background: "rgba(29, 26, 22, 0.2)", backdropFilter: "blur(2px)", zIndex: 89, display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: "0 24px 96px 24px" },
  fabMenu: { background: "var(--paper)", borderRadius: 14, border: "1px solid var(--ink-line)", boxShadow: "0 20px 40px -10px rgba(0, 0, 0, 0.25)", padding: 8, minWidth: 260, maxWidth: 320, display: "flex", flexDirection: "column", gap: 2 },
  fabMenuItem: { display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: "transparent", border: "none", borderRadius: 8, cursor: "pointer", textAlign: "left", color: "var(--ink)", transition: "background 0.1s" },
  fabDivider: { height: 1, background: "var(--ink-line)", margin: "4px 8px" },

  searchResult: { display: "flex", alignItems: "center", gap: 12, padding: "10px 24px", background: "transparent", border: "none", width: "100%", textAlign: "left", cursor: "pointer", transition: "background 0.1s" },
  kbd: { padding: "3px 7px", borderRadius: 4, background: "var(--paper-soft)", border: "1px solid var(--ink-line)", fontSize: 11, fontWeight: 600, color: "var(--ink-soft)", fontFamily: "monospace" },

  // ────────────────────────────────────────────────
  // Home Base
  // ────────────────────────────────────────────────
  greetingRow: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 28, gap: 24, flexWrap: "wrap" },
  greeting: { fontFamily: "var(--font-display)", fontSize: 30, fontWeight: 400, color: "var(--ink)", letterSpacing: "-0.02em", lineHeight: 1.1 },
  greetingSub: { fontSize: 13, color: "var(--ink-soft)", marginTop: 4 },
  weatherBox: { display: "flex", alignItems: "center", gap: 12, padding: "12px 18px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12 },

  miniStatsRow: { display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 32, alignItems: "center" },
  miniStat: { padding: "10px 16px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 10, minWidth: 110 },
  miniStatHighlight: { background: "var(--ink)", color: "var(--paper)", border: "1px solid var(--ink)" },
  miniStatAlert: { display: "inline-flex", alignItems: "center", gap: 6, padding: "10px 16px", background: "var(--accent)", color: "var(--paper)", border: "none", borderRadius: 10, fontSize: 13, fontWeight: 500, cursor: "pointer", marginLeft: "auto" },

  // To-do lists on home page
  todosRow: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 },
  todoBoxCard: { background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, display: "flex", flexDirection: "column", overflow: "hidden" },
  todoBoxHeader: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", borderBottom: "1px solid var(--ink-line)", background: "var(--paper)" },
  todoBoxTitle: { fontFamily: "var(--font-display)", fontSize: 17, fontWeight: 500, margin: 0, color: "var(--ink)" },
  todoBoxBody: { padding: "10px 14px", minHeight: 80, maxHeight: 260, overflowY: "auto" },
  todoClearBtn: { background: "transparent", border: "none", color: "var(--ink-soft)", fontSize: 11, cursor: "pointer", padding: "2px 6px", textDecoration: "underline" },

  urgentPill: { display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 16px", background: "var(--accent)", color: "var(--paper)", border: "none", borderRadius: 10, fontSize: 13, fontWeight: 500, cursor: "pointer", marginBottom: 28, transition: "transform 0.15s, box-shadow 0.15s" },

  // ─── Widget system ────────────────────────────────────────────────────────
  widgetGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, alignItems: "start" },
  widgetSlot: { transition: "all 0.15s" },
  widgetSlotEdit: { padding: 6, background: "rgba(196, 96, 47, 0.04)", border: "1px dashed var(--accent-soft)", borderRadius: 14 },
  widgetSlotDragging: { opacity: 0.4 },
  widgetEditBar: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px 8px 8px", marginBottom: 4 },
  widgetEditBtn: { background: "transparent", border: "1px solid var(--ink-line)", borderRadius: 6, padding: "3px 8px", fontSize: 12, color: "var(--ink)", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: 24, height: 22 },
  editModeBanner: { display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", background: "linear-gradient(135deg, rgba(196, 96, 47, 0.1), rgba(196, 96, 47, 0.03))", border: "1px solid var(--accent-soft)", borderRadius: 12, marginBottom: 20 },
  addWidgetCard: { padding: "14px 16px", background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 10, textAlign: "left", cursor: "pointer", transition: "all 0.15s" },
  columnEmptyDrop: { minHeight: 120, border: "2px dashed var(--ink-line)", borderRadius: 14 },

  // Calendar widget
  calBox: { background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, padding: 12 },
  calMonth: { fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 500, color: "var(--ink)", textAlign: "center", marginBottom: 8 },
  calGrid: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2 },
  calDow: { textAlign: "center", fontSize: 10, fontWeight: 600, color: "var(--ink-soft)", textTransform: "uppercase", padding: "4px 0" },
  calCell: { background: "var(--paper)", border: "1px solid transparent", borderRadius: 6, padding: "6px 4px", textAlign: "center", fontSize: 12, color: "var(--ink)", cursor: "pointer", minHeight: 40, transition: "background 0.1s" },
  calCellToday: { background: "rgba(196, 96, 47, 0.1)", color: "var(--accent)" },
  calCellSelected: { background: "var(--ink)", color: "var(--paper)", border: "1px solid var(--ink)" },
  calDetail: { marginTop: 12, padding: "10px 12px", background: "var(--paper)", border: "1px solid var(--ink-line)", borderRadius: 8 },
  calItem: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: "1px solid var(--ink-line)", textAlign: "left", background: "transparent", border: "none", borderBottom: "1px solid var(--ink-line)", width: "100%", cursor: "pointer", color: "var(--ink)" },

  // ────────────────────────────────────────────────
  // Home Base (legacy/older styles still in use)
  // ────────────────────────────────────────────────

  homeGrid: { display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 32, alignItems: "start" },
  sectionTitleRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },

  linkGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 12 },
  linkTile: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: "16px 8px", background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, textDecoration: "none", transition: "all 0.15s", minHeight: 88, overflow: "hidden" },
  linkRemoveBtn: { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", background: "var(--ink)", color: "var(--paper)", border: "none", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", zIndex: 2, pointerEvents: "auto" },
  linkIconToggleBtn: { position: "absolute", top: -6, left: -6, width: 22, height: 22, borderRadius: "50%", background: "var(--paper)", color: "var(--ink)", border: "1px solid var(--ink-line)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", zIndex: 2, pointerEvents: "auto", fontSize: 12, padding: 0 },
  linkAddRow: { display: "flex", gap: 8, marginTop: 14, padding: "12px", background: "var(--paper-soft)", border: "1px dashed var(--ink-line)", borderRadius: 10, flexWrap: "wrap" },

  next7Box: { background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, overflow: "hidden" },
  next7Row: { display: "flex", gap: 14, padding: "10px 14px", borderBottom: "1px solid var(--ink-line)", alignItems: "flex-start" },
  next7Today: { background: "rgba(196, 96, 47, 0.06)" },
  next7Date: { minWidth: 36, textAlign: "center", color: "var(--ink)" },
  next7Event: { display: "block", width: "100%", background: "transparent", border: "none", padding: "2px 0", textAlign: "left", fontSize: 13, color: "var(--ink)", cursor: "pointer" },

  todoBox: { background: "var(--paper-soft)", border: "1px solid var(--ink-line)", borderRadius: 12, padding: "12px 14px" },
  todoRow: { display: "flex", alignItems: "center", gap: 10, padding: "4px 0" },
  todoAddRow: { display: "flex", gap: 8, padding: "10px 14px", borderTop: "1px solid var(--ink-line)", background: "var(--paper)" },

  notesPad: { width: "100%", minHeight: 140, padding: "14px 16px", border: "1px solid var(--ink-line)", borderRadius: 12, background: "var(--paper-soft)", fontSize: 14, lineHeight: 1.6, color: "var(--ink)", fontFamily: "var(--font-body)", resize: "vertical" },

  recentList: { display: "flex", flexDirection: "column", gap: 1, background: "var(--ink-line)", border: "1px solid var(--ink-line)", borderRadius: 10, overflow: "hidden" },
  recentRow: { display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", background: "var(--paper)", border: "none", width: "100%", textAlign: "left", cursor: "pointer", transition: "background 0.15s" },
};

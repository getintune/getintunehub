import type { Config } from "../../core/config.js";

/**
 * Wave (waveapps.com): where Get In Tune's site invoices are made and sent. The app only creates DRAFT invoices,
 * always after she says Yes; her VA reviews and sends them from Wave. It never sends, approves, edits or deletes.
 *
 * Live: Wave's public GraphQL API with an access token from Wave's developer portal (WAVE_ACCESS_TOKEN in .env, never
 * uploaded) and the business it's for (WAVE_BUSINESS_ID, picked when connecting).
 */
export interface WaveCustomer {
  id: string;
  name: string;
}
export interface WaveProduct {
  id: string;
  name: string;
}
export interface WaveLine {
  productId: string;
  description: string;
  quantity: number;
  unitPrice: number;
}
export interface NewWaveInvoice {
  customerId: string;
  /** YYYY-MM-DD */
  invoiceDate: string;
  dueDate?: string;
  /** Wave numbers it itself when left out. */
  invoiceNumber?: string;
  title?: string;
  subhead?: string;
  /** "Notes / Terms" on the invoice. */
  memo?: string;
  footer?: string;
  items: WaveLine[];
}
/** What a customer's last invoice looked like, to make the next one the same way. */
export interface WavePastInvoice {
  number: string;
  invoiceDate: string;
  dueDate: string;
  title: string;
  subhead: string;
  memo: string;
  footer: string;
}
export interface WaveInvoice {
  id: string;
  number: string;
  viewUrl: string;
  status: string;
}

export interface WaveClient {
  readonly kind: "mock" | "wave";
  connected(): boolean;
  businesses(): Promise<{ id: string; name: string }[]>;
  customers(): Promise<WaveCustomer[]>;
  products(): Promise<WaveProduct[]>;
  /** Creates a DRAFT invoice. Callers ask her first. */
  createDraft(inv: NewWaveInvoice): Promise<WaveInvoice>;
  /** This customer's newest invoice that isn't a draft (null if none). */
  lastInvoice(customerId: string): Promise<WavePastInvoice | null>;
  /** False when the invoice is gone from Wave (removed there). */
  invoiceExists(id: string): Promise<boolean>;
  /** Forget remembered customers and items, so the next read gets ones just made in Wave. */
  refresh?(): void;
}

const API = "https://gql.waveapps.com/graphql/public";

export class LiveWave implements WaveClient {
  readonly kind = "wave" as const;
  private cache: { customers?: WaveCustomer[]; products?: WaveProduct[]; at: number } = { at: 0 };
  constructor(private o: { token: string; businessId: string }, private fetchFn: typeof fetch = fetch) {}
  connected() {
    return !!this.o.token && !!this.o.businessId;
  }

  private async gql(query: string, variables: Record<string, unknown> = {}): Promise<any> {
    if (!this.o.token) throw new Error("Wave isn't connected yet: double-click Connect Wave in the app's folder.");
    const r = await this.fetchFn(API, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.o.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403 || /unauthori[sz]ed|not authenticated/i.test(j.errors?.[0]?.message ?? ""))
      throw new Error("Wave didn't accept the access token. Double-click Connect Wave and make a new one.");
    if (!r.ok || j.errors?.length) throw new Error(`Wave: ${j.errors?.[0]?.message ?? r.statusText}`);
    return j.data;
  }

  refresh() {
    this.cache = { at: 0 };
  }

  private fresh() {
    if (Date.now() - this.cache.at > 5 * 60_000) this.cache = { at: Date.now() };
    return this.cache;
  }

  async businesses(): Promise<{ id: string; name: string }[]> {
    const d = await this.gql(`query { businesses(page: 1, pageSize: 50) { edges { node { id name isPersonal isArchived } } } }`);
    return (d.businesses?.edges ?? []).map((e: any) => e.node).filter((b: any) => !b.isArchived).map((b: any) => ({ id: String(b.id), name: String(b.name) }));
  }

  private async pages<T>(field: "customers" | "products", map: (n: any) => T | null): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 10; page++) {
      const d = await this.gql(
        `query($b: ID!, $p: Int!) { business(id: $b) { ${field}(page: $p, pageSize: 100) { pageInfo { currentPage totalPages } edges { node { id name${field === "products" ? " isArchived isSold" : ""} } } } } }`,
        { b: this.o.businessId, p: page },
      );
      const c = d.business?.[field];
      for (const e of c?.edges ?? []) {
        const v = map(e.node);
        if (v) out.push(v);
      }
      if (!c || page >= (c.pageInfo?.totalPages ?? 1)) break;
    }
    return out;
  }

  async customers() {
    const c = this.fresh();
    return (c.customers ??= await this.pages("customers", (n) => ({ id: String(n.id), name: String(n.name ?? "") })));
  }

  async products() {
    const c = this.fresh();
    return (c.products ??= await this.pages("products", (n) => (n.isArchived || n.isSold === false ? null : { id: String(n.id), name: String(n.name ?? "") })));
  }

  async lastInvoice(customerId: string): Promise<WavePastInvoice | null> {
    const d = await this.gql(
      `query($b: ID!, $c: ID!) { business(id: $b) { invoices(page: 1, pageSize: 20, customerId: $c, sort: [INVOICE_DATE_DESC]) { edges { node { status invoiceNumber invoiceDate dueDate title subhead memo footer } } } } }`,
      { b: this.o.businessId, c: customerId },
    );
    const n = (d.business?.invoices?.edges ?? []).map((e: any) => e.node).find((x: any) => x && x.status !== "DRAFT");
    const s = (v: unknown) => String(v ?? "");
    return n ? { number: s(n.invoiceNumber), invoiceDate: s(n.invoiceDate), dueDate: s(n.dueDate), title: s(n.title), subhead: s(n.subhead), memo: s(n.memo), footer: s(n.footer) } : null;
  }

  async invoiceExists(id: string) {
    try {
      const d = await this.gql(`query($b: ID!, $i: ID!) { business(id: $b) { invoice(id: $i) { id } } }`, { b: this.o.businessId, i: id });
      return !!d.business?.invoice?.id;
    } catch (e) {
      if (/not found|does not exist|no invoice/i.test((e as Error).message)) return false;
      throw e;
    }
  }

  async createDraft(inv: NewWaveInvoice) {
    const d = await this.gql(
      `mutation($input: InvoiceCreateInput!) { invoiceCreate(input: $input) { didSucceed inputErrors { message path } invoice { id invoiceNumber viewUrl status } } }`,
      {
        input: {
          businessId: this.o.businessId,
          customerId: inv.customerId,
          status: "DRAFT",
          invoiceDate: inv.invoiceDate,
          ...(inv.dueDate ? { dueDate: inv.dueDate } : {}),
          ...(inv.invoiceNumber ? { invoiceNumber: inv.invoiceNumber } : {}),
          ...(inv.title ? { title: inv.title } : {}),
          ...(inv.subhead ? { subhead: inv.subhead } : {}),
          ...(inv.memo ? { memo: inv.memo } : {}),
          ...(inv.footer ? { footer: inv.footer } : {}),
          items: inv.items.map((i) => ({ productId: i.productId, description: i.description, quantity: String(i.quantity), unitPrice: String(i.unitPrice) })),
        },
      },
    );
    const r = d.invoiceCreate;
    if (!r?.didSucceed) throw new Error(`Wave didn't make the draft: ${(r?.inputErrors ?? []).map((e: any) => e.message).join("; ") || "no reason given"}`);
    return { id: String(r.invoice.id), number: String(r.invoice.invoiceNumber ?? ""), viewUrl: String(r.invoice.viewUrl ?? "https://next.waveapps.com/"), status: String(r.invoice.status ?? "DRAFT") };
  }
}

/** Practice Wave: made-up customers and one product; drafts are kept in memory only. */
export class MockWave implements WaveClient {
  readonly kind = "mock" as const;
  drafts: (NewWaveInvoice & WaveInvoice)[] = [];
  constructor(
    private list: WaveCustomer[] = [
      { id: "c1", name: "Sunrise" },
      { id: "c2", name: "Harbor P" },
      { id: "c3", name: "Harbor WH" },
      { id: "c4", name: "Harbor Long Beach" },
      { id: "c5", name: "Pine Valley" },
      { id: "c6", name: "Meadow" },
    ],
    private items: WaveProduct[] = [{ id: "p1", name: "Music therapy group" }],
    /** Customer id → their last sent invoice (made up). */
    public past: Record<string, WavePastInvoice> = {},
  ) {}
  async lastInvoice(customerId: string) {
    return this.past[customerId] ?? null;
  }
  async invoiceExists(id: string) {
    return this.drafts.some((d) => d.id === id);
  }
  connected() {
    return true;
  }
  async businesses() {
    return [{ id: "b1", name: "Get In Tune Inc. (practice)" }];
  }
  async customers() {
    return this.list;
  }
  async products() {
    return this.items;
  }
  async createDraft(inv: NewWaveInvoice) {
    const d = { ...inv, id: `inv${this.drafts.length + 1}`, number: String(1001 + this.drafts.length), viewUrl: "https://next.waveapps.com/", status: "DRAFT" };
    this.drafts.push(d);
    return d;
  }
}

/** On her Mac before Connect Wave: no practice data (it would look real), just "not connected". */
export class NotConnectedWave implements WaveClient {
  readonly kind = "wave" as const;
  connected() {
    return false;
  }
  private no(): never {
    throw new Error("Wave isn't connected yet: double-click Connect Wave in the app's folder.");
  }
  async businesses() {
    return this.no();
  }
  async customers() {
    return this.no();
  }
  async products() {
    return this.no();
  }
  async createDraft() {
    return this.no();
  }
  async lastInvoice() {
    return this.no();
  }
  async invoiceExists(): Promise<boolean> {
    return this.no();
  }
}

export function makeWave(cfg: Config): WaveClient {
  if (cfg.wave.driver === "wave") return new LiveWave({ token: cfg.wave.token, businessId: cfg.wave.businessId });
  return cfg.mode === "live" ? new NotConnectedWave() : new MockWave();
}

export type MarketingReport = {
  filters: Record<string, string[]>;
  overview: { label: string; value: string; detail: string }[];
  funnel: {
    label: string;
    count: number | null;
    detail: string;
    conversion: number | null;
    abandonment: number | null;
  }[];
  tables: Record<string, { columns: string[]; rows: string[][]; note: string }>;
  configuration: Record<string, string>;
};

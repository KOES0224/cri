/**
 * Shared class names for admin pages, so headers, cards, toolbars and tables look and size the same everywhere.
 * Tables: give the table a min width and keep short cells (dates, badges, buttons, numbers) on one line with
 * `nowrap`, so narrow windows scroll the table sideways instead of squeezing words letter by letter.
 * Toolbars: a search field uses `searchField` (it may grow but never shrinks below 16rem), so the controls after it
 * wrap to the next line instead of sliding underneath it.
 */
export const ui = {
  pageHeader: "mb-6 flex flex-wrap items-end justify-between gap-4",
  pageTitle: "text-3xl font-bold tracking-tight text-slate-900",
  pageLead: "mt-2 max-w-3xl text-sm text-slate-500",
  card: "rounded-2xl border border-slate-200 bg-white",
  cardHeader: "flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4",
  cardTitle: "text-base font-semibold text-slate-900",
  cardLead: "mt-0.5 text-xs text-slate-500",
  toolbar: "flex flex-wrap items-end gap-3 border-b border-slate-200 p-5",
  searchField: "min-w-64 flex-[1_1_16rem]",
  field: "min-w-0",
  label: "mb-1.5 block text-xs font-semibold text-slate-600",
  input: "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100",
  select: "max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100",
  btnPrimary: "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50",
  btnSecondary: "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50",
  btnDanger: "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-rose-200 bg-white px-3 py-2 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50",
  btnSmall: "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50",
  iconButton: "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50",
  tableWrap: "overflow-x-auto",
  table: "w-full text-left text-sm",
  thead: "bg-slate-50 text-xs text-slate-500",
  th: "whitespace-nowrap px-4 py-3 font-semibold",
  td: "px-4 py-3 align-top",
  nowrap: "whitespace-nowrap",
  badge: "inline-flex max-w-full items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-5",
  empty: "p-10 text-center text-sm text-slate-500",
  tabs: "flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1",
  tab: "whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors",
  tabOn: "bg-white text-slate-900 shadow-sm",
  tabOff: "text-slate-500 hover:text-slate-800",
} as const;

export const tone = {
  slate: "bg-slate-100 text-slate-700",
  blue: "bg-blue-50 text-blue-700",
  violet: "bg-violet-50 text-violet-700",
  amber: "bg-amber-50 text-amber-800",
  rose: "bg-rose-50 text-rose-700",
  emerald: "bg-emerald-50 text-emerald-700",
  sky: "bg-sky-50 text-sky-700",
} as const;
export type Tone = keyof typeof tone;

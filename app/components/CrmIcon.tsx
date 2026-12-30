const paths = {
  dashboard: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  people: "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8.5 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8M16 4a4 4 0 0 1 0 7.6M22 21v-2a5 5 0 0 0-4-4.9",
  pipeline: "M3 4h18v2l-7 8v7l-4-2v-5L3 6z",
  reports: "M3 21h18M5 17v-6h3v6M11 17V7h3v10M17 17V3h3v14",
  campaign: "M3 9v6h4l12 5V4L7 9zM7 9v6l2 6H5l-1-6M22 10v4",
  mail: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 7l9 6 9-6",
  page: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 9h18M7 6h.1M10 6h.1",
  video: "M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM16 10l6-4v12l-6-4",
  listen: "M3 17v-5a9 9 0 0 1 18 0v5M3 12h4v7H5a2 2 0 0 1-2-2zM21 12h-4v7h2a2 2 0 0 0 2-2zM19 19q0 3-6 3",
  target: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 12h.1",
  chat: "M21 11a9 9 0 0 1-9 9 12 12 0 0 1-5-.9L3 21l1.3-4.7A9 9 0 1 1 21 11ZM8 10h8M8 14h5",
  send: "M21 3 3 10l8 3 3 8zM11 13 21 3",
  settings: "M10 2h4l.8 2.5 2.3 1.3 2.5-.5 2 3.4-1.8 2V13l1.8 2-2 3.5-2.5-.5-2.3 1.4L14 22h-4l-.8-2.6L7 18l-2.5.5-2-3.5 1.8-2v-2.3l-1.8-2 2-3.4 2.5.5 2.2-1.3zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0",
  user: "M16 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M9.5 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8M16 11l2 2 4-5",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  down: "m6 9 6 6 6-6", menu:"M3 5h18M3 12h18M3 19h18", close:"M5 5l14 14M19 5 5 19",
  plus:"M12 5v14M5 12h14", check:"m4 12 5 5L20 6",
  calendar:"M3 5h18v16H3zM3 10h18M7 3v4M17 3v4",
  bell:"M18 9a6 6 0 0 0-12 0q0 6-3 8h18q-3-2-3-8M10 21a3 3 0 0 0 4 0",
  reply:"M10 6 3 12l7 6v-4c5 0 8 1 11 5-1-9-6-10-11-10z",
  panel:"M3 4h18v16H3zM9 4v16", exit:"M10 4H4v16h6M9 12h12m-5-5 5 5-5 5",
  copy:"M9 9h12v12H9zM15 6V3H3v12h3",
  edit:"m15 5 4 4M4 16 17 3a2.8 2.8 0 0 1 4 4L8 20l-5 1z",
} as const;

export type CrmSymbol = keyof typeof paths;
export function Icon({ name, size=20 }: { name: CrmSymbol; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

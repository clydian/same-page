export type Announcement = { id: string; title: string; body: string; published: number; revision: number };
export type Bulletin = { items: Announcement[]; more: boolean; version: number; manage: boolean };
export const titleLimit = 100;
export const bodyLimit = 4000;

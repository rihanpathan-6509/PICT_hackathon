import { create } from "zustand";
import { createContext, useContext } from "react";
import type { User, Geo, Snapshot, District, Plan, Case, Run } from "../model";

export type View = {
  district: string;
  alert: string;
  detail: string;
  days: 7 | 14;
  playing: boolean;
  speed: number;
  plan?: Plan;
  cases: Case[];
  set: (v: Partial<View>) => void;
};

export const initial = {
  district: "",
  alert: "",
  detail: "",
  days: 7 as const,
  playing: false,
  speed: 1,
  plan: undefined,
  cases: [],
};

export const useView = create<View>((set) => ({ ...initial, set }));

export type Context = {
  s: Snapshot;
  user: User;
  geo: Geo;
  mock: boolean;
  rows: District[];
  d: District;
  canWrite: boolean;
  admin: boolean;
  name: (id: string) => string;
  logout: () => void;
  reload: () => void;
  runs: Run[];
  choose: (r: Run, date: string) => void;
  browseDate?: (date: string) => void;
  viewingHistory?: boolean;
  busy: boolean;
  requestDistrictDetail?: (districtId: string) => void;
  loadingDistrict?: boolean;
  serviceLabel?: string;
};

export const Space = createContext<Context>(null!);
export const useSpace = () => useContext(Space);

export type PortalContextValue = {
  user: User;
  mock: boolean;
  runs: Run[];
  runIndex: number;
  selectRun: (index: number) => void;
  logout: () => void;
  serviceLabel: string;
};

export const PortalSpace = createContext<PortalContextValue>(null!);
export const usePortalSpace = () => useContext(PortalSpace);

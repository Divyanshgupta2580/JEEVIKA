import { createContext, useContext } from "react";
import type { HospitalContextType } from "./HospitalContext";

export const HospitalContext = createContext<HospitalContextType | undefined>(undefined);

export function usePublicHospital() {
  return useContext(HospitalContext);
}

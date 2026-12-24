import type { FloorPlan } from "@/features/map/floor-plan";

export interface EventProfile {
  plan: FloorPlan;
  logos: { primary: string; secondary: string; alt: string } | null;
  card: { title: string; heading: string; caption: string; prefix: string; description: string };
}

export { profile } from "@/starter/profile";

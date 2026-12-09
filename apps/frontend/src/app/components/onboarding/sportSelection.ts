import type { CatalogItem } from "@/types/api"

export function selectedSport(value: string, sports: CatalogItem[] | null): string | null {
  return sports?.find((sport) => sport.id === value)?.id ?? null
}

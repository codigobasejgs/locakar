"use client";

import { useUnits } from "@/components/modules/use-units";
import { Field, Select } from "@/components/ui/form";
import { useAdminData } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { moduleOn } from "@/lib/modules";
import type { Rental } from "@/types";

/** Onde o carro foi devolvido. Só aparece com Unidades ligada e mais de uma loja; o banco leva o carro para a unidade escolhida. */
export function ReturnUnit(props: { rental: Rental; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { modules } = useOrganization();
  return moduleOn(modules, "branches") ? <Picker {...props} /> : null;
}

function Picker({ rental, value, onChange, disabled }: { rental: Rental; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const units = useUnits(), { data } = useAdminData();
  if (units.options.length < 2) return null;
  const home = rental.returnUnitId ?? data?.vehicles.find((v) => v.id === rental.vehicleId)?.unitId;
  return (
    <Field label="Devolvido em" htmlFor="return-unit" hint="O carro passa a ficar disponível nesta unidade">
      <Select id="return-unit" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} options={units.options} placeholder={home ? `${units.name(home)} (não mudou)` : "Não informar"} />
    </Field>
  );
}

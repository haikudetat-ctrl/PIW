"use server";

import { revalidatePath } from "next/cache";
import { parseMyAccess } from "@/lib/auth/access";
import { createServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { importLeadMasterExport } from "@/modules/access-route/leadmaster-export";
import { SupabaseAccessRouteRepository } from "@/modules/access-route/repository";
import { createLeadMasterUploadHandler } from "./leadmaster-upload-handler";
import type { LeadMasterUploadState } from "./leadmaster-upload-state";

const handler = createLeadMasterUploadHandler({
  getAccess: async () => {
    const supabase = await createServerClient();
    const { data } = await supabase.rpc("get_my_access");
    return parseMyAccess(data);
  },
  // Rows are written with the service role, always bound to the uploader's own company.
  importExport: ({ text, companyId }) =>
    importLeadMasterExport({
      text,
      companyId,
      now: new Date(),
      repository: new SupabaseAccessRouteRepository(createServiceClient()),
    }),
  revalidate: () => {
    revalidatePath("/");
    revalidatePath("/access-route");
    revalidatePath("/access-route/leadmaster");
  },
});

export async function uploadLeadMasterExport(
  previous: LeadMasterUploadState,
  formData: FormData,
): Promise<LeadMasterUploadState> {
  return handler(previous, formData);
}

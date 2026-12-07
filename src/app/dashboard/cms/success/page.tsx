import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import AdminLayout from "../../_components/AdminLayout";
import { getSuccessStories } from "@/app/actions/success";
import AdminSuccessList from "../../_components/AdminSuccessList";

export default async function AdminSuccessCMS() {
  const stories = await getSuccessStories();

  return (
    <AdminLayout>
      <div className="mb-8">
        <Link href="/dashboard/cms" className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-900 transition-colors mb-4">
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to CMS Hub
        </Link>
        <h1 className="text-3xl font-bold tracking-tight text-gray-900">Student Success</h1>
        <p className="mt-2 text-sm text-gray-500">Manage alumni placements and publish new success stories.</p>
      </div>

      <AdminSuccessList initialStories={stories} />
    </AdminLayout>
  );
}

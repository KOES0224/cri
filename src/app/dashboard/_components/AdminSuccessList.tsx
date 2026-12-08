"use client";

import { useState } from "react";
import { PlusCircle, Edit, Trash2 } from "lucide-react";
import SuccessStoryForm from "./SuccessStoryForm";
import { deleteSuccessStory } from "@/app/actions/success";
import { useRouter } from "next/navigation";
import { ui } from "./admin-ui";

type Story = {
  id: string;
  slug: string | null;
  name: string;
  university: string;
  major: string;
  projectTitle: string;
  description: string | null;
  imageUrl: string | null;
  externalLink: string | null;
  createdAt: Date;
};

export default function AdminSuccessList({ initialStories }: { initialStories: Story[] }) {
  const router = useRouter();
  const [isCreating, setIsCreating] = useState(false);
  const [editingStory, setEditingStory] = useState<Story | null>(null);

  const handleDelete = async (id: string) => {
    if (confirm("Are you sure you want to delete this story?")) {
      const result = await deleteSuccessStory(id);
      if (result.success) {
        router.refresh();
      } else {
        alert(result.error);
      }
    }
  };

  const closeForm = () => {
    setIsCreating(false);
    setEditingStory(null);
  };

  if (isCreating || editingStory) {
    return (
      <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
        <h3 className="text-xl font-bold text-gray-900 mb-6">
          {isCreating ? "Add new Success Story" : "Edit Success Story"}
        </h3>
        <SuccessStoryForm 
          initialData={editingStory || undefined} 
          onSuccess={closeForm} 
          onCancel={closeForm} 
        />
      </div>
    );
  }

  return (
    <div className={`${ui.card} overflow-hidden`}>
      <div className={ui.cardHeader}>
        <h2 className={ui.cardTitle}>Manage Success Stories</h2>
        <button
          onClick={() => setIsCreating(true)}
          className={ui.btnPrimary}
        >
          <PlusCircle className="w-4 h-4" />
          New Story
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <thead className="bg-gray-50 border-b border-gray-100 text-gray-600">
            <tr>
              <th className="px-6 py-4 font-medium">Student</th>
              <th className="px-6 py-4 font-medium whitespace-nowrap hidden md:table-cell">University</th>
              <th className="px-6 py-4 font-medium whitespace-nowrap hidden lg:table-cell">Major</th>
              <th className="px-6 py-4 font-medium whitespace-nowrap text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {initialStories.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-6 py-12 text-center text-gray-500">
                  No success stories published yet. Create your first one!
                </td>
              </tr>
            ) : (
              initialStories.map((story) => (
                <tr key={story.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4 font-medium text-gray-900">{story.name}</td>
                  <td className="px-6 py-4 text-gray-500 hidden md:table-cell">{story.university}</td>
                  <td className="px-6 py-4 hidden lg:table-cell">
                     <span className="px-2.5 py-1 inline-flex whitespace-nowrap text-xs leading-5 font-semibold rounded-full bg-gray-100 text-gray-800">
                       {story.major}
                     </span>
                  </td>
                  <td className="px-6 py-4 text-right whitespace-nowrap space-x-2">
                    <button
                      onClick={() => setEditingStory(story)}
                      className="text-blue-600 hover:text-blue-900 bg-blue-50 p-2 rounded-md hover:bg-blue-100" title="Edit"
                    >
                      <Edit className="w-4 h-4 inline" />
                    </button>
                    <button
                      onClick={() => handleDelete(story.id)}
                      className="text-red-600 hover:text-red-900 bg-red-50 p-2 rounded-md hover:bg-red-100"
                    >
                      <Trash2 className="w-4 h-4 inline" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

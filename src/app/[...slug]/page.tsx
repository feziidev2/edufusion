import EduFusionApp from "@/components/edufusion-app";
import { pageForPath } from "@/lib/data";

type PageProps = {
  params: Promise<{ slug?: string[] }>;
};

export default async function RoutedPage({ params }: PageProps) {
  const { slug = [] } = await params;
  const path = `/${slug.join("/")}`;
  return <EduFusionApp page={pageForPath(path)} />;
}

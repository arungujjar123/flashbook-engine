import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold text-white">Page not found</h1>
      <Link to="/" className="text-emerald-400 hover:underline">
        Back home
      </Link>
    </div>
  );
}

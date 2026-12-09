import { Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { BookPage, BookRedirect } from './pages/BookPage';
import { HomePage } from './pages/HomePage';
import { HowItWorksPage } from './pages/HowItWorksPage';
import { MyBookingsPage } from './pages/MyBookingsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RacePage } from './pages/RacePage';

// Keep in sync with UI_ROUTES in src/web/web.router.ts (the server's index.html fallback).
export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="book" element={<BookRedirect />} />
        <Route path="book/:showId" element={<BookPage />} />
        <Route path="race" element={<RacePage />} />
        <Route path="how-it-works" element={<HowItWorksPage />} />
        <Route path="me" element={<MyBookingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

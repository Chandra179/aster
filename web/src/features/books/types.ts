export type BookMetric = {
  value: number;
  metric: string;
};

export type BookRating = {
  value: number;
  scale: number;
  count?: number;
};

export type BookSource = {
  license?: string;
  provider: string;
  id?: string;
  url?: string;
  popularity?: BookMetric;
  rating?: BookRating;
};

export type AccessOption = {
  provider: string;
  format: string;
  url: string;
  title?: string;
  authors?: string[];
  year?: number;
  language?: string;
  size_bytes?: number;
  isbns?: string[];
  match_type?: string;
  rights_status?: string;
};

export type Book = {
  id?: string;
  title: string;
  authors?: string[];
  description?: string;
  year?: number;
  year_kind?: string;
  genres?: string[];
  subjects?: string[];
  languages?: string[];
  isbns?: string[];
  url?: string;
  cover_url?: string;
  license?: string;
  access_urls?: string[];
  access_options?: AccessOption[];
  popularity?: BookMetric;
  rating?: BookRating;
  source: BookSource;
};

export type SearchResult = {
  key: string;
  book: Book;
  sources: BookSource[];
  rrf_score: number;
};

export type ProviderStatus = {
  provider: string;
  status: "ok" | "partial" | "skipped" | "error";
  reason?: string;
  count?: number;
};

export type SearchResponse = {
  results: SearchResult[];
  providers: ProviderStatus[];
  limit: number;
  page?: number;
  has_more?: boolean;
};

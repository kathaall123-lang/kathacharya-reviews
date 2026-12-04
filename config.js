// Where the review page finds the Kathacharya Reviews database (Supabase).
// The "anon" key is meant to be public: on its own it can only call the review_* functions with a
// review's secret link. Never put the service_role key here.
window.KD_REVIEWS = {
  supabaseUrl: '',
  anonKey: '',
};

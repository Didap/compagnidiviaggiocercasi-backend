/**
 * Le bozze non si leggono dalla REST API: Strapi v5 accetterebbe ?status=draft
 * da chiunque abbia il permesso find (es. recensioni non ancora approvate,
 * anche popolate da /api/trips?status=draft). La dashboard legge le bozze
 * delle recensioni solo tramite la route admin /api/reviews/moderation.
 */
export default () => {
  return async (ctx: any, next: () => Promise<void>) => {
    if (ctx.method === 'GET' && ctx.path.startsWith('/api/') && ctx.query.status !== undefined) {
      const { status, ...rest } = ctx.query;
      ctx.query = rest;
    }
    await next();
  };
};

import { factories } from '@strapi/strapi'

// In Strapi v5 ogni recensione ha una riga bozza; quelle approvate anche una
// pubblicata. Restituisce una riga per recensione (la bozza) con il publishedAt
// della versione pubblicata, oppure null se è in attesa di approvazione.
async function listReviews(where: Record<string, any> = {}) {
    const rows: any[] = await strapi.db.query('api::review.review').findMany({
        where,
        populate: {
            trip: { select: ['documentId', 'title', 'slug'] },
            user: { select: ['username'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const publishedAt = new Map(rows.filter((r) => r.publishedAt).map((r) => [r.documentId, r.publishedAt]));
    return rows
        .filter((r) => !r.publishedAt)
        .map((r) => ({ ...r, publishedAt: publishedAt.get(r.documentId) ?? null }));
}

// publish/unpublish su un documentId inesistente non lanciano errori in v5:
// si verifica prima che la recensione esista per rispondere 404.
async function setPublished(ctx: any, publish: boolean) {
    const documentId = ctx.params.id;
    const reviews = strapi.documents('api::review.review');
    const existing = await reviews.findOne({ documentId, status: 'draft' });
    if (!existing) {
        return ctx.notFound('Recensione non trovata.');
    }
    const doc = publish
        ? await reviews.publish({ documentId })
        : await reviews.unpublish({ documentId });
    return { data: doc };
}

export default factories.createCoreController('api::review.review', ({ strapi }) => ({
    // Chiunque può lasciare una recensione dalla pagina del viaggio, anche senza
    // account. Nasce sempre come BOZZA: diventa pubblica solo quando l'admin la
    // approva dalla dashboard (route custom /publish).
    async create(ctx) {
        const user = ctx.state.user;
        const body = ctx.request.body?.data ?? {};

        // Honeypot anti-bot: campo nascosto che un utente vero lascia vuoto.
        // Si risponde come se fosse andata a buon fine, senza salvare nulla.
        if (body.website) {
            ctx.status = 201;
            return { data: null };
        }

        const trip: any = body.trip && await strapi.db.query('api::trip.trip').findOne({
            where: { documentId: String(body.trip) },
            select: ['documentId'],
        });
        if (!trip) {
            return ctx.badRequest('Viaggio non valido.');
        }

        const rating = Number(body.rating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
            return ctx.badRequest('La valutazione deve essere da 1 a 5 stelle.');
        }
        const content = typeof body.content === 'string' ? body.content.trim() : '';
        if (content.length > 2000) {
            return ctx.badRequest('La recensione può essere lunga al massimo 2000 caratteri.');
        }

        // Sul sito si mostra solo il nome: mai cognome o email (lo username è l'email)
        const givenName = typeof body.authorName === 'string' ? body.authorName.trim() : '';
        const authorName = user?.firstName?.trim() || givenName;
        if (authorName.length < 2 || authorName.length > 60) {
            return ctx.badRequest('Inserisci il tuo nome (da 2 a 60 caratteri).');
        }

        let verified = false;
        let travelPeriod = '';

        if (user) {
            const existing = await strapi.db.query('api::review.review').findOne({
                where: { user: { id: user.id }, trip: { documentId: trip.documentId } },
                select: ['id'],
            });
            if (existing) {
                return ctx.badRequest('Hai già recensito questo viaggio.');
            }

            // "Verificato" = prenotazione confermata per questo viaggio, già concluso
            const today = new Date().toISOString().slice(0, 10);
            const booking: any = await strapi.db.query('api::booking.booking').findOne({
                where: {
                    user: { id: user.id },
                    bookingStatus: 'confirmed',
                    offer: { trip: { documentId: trip.documentId }, endDate: { $lte: today } },
                },
                populate: { offer: { select: ['startDate', 'endDate'] } },
            });

            if (booking) {
                verified = true;
                const fmt = (d: string) => new Date(d).toLocaleDateString('it-IT', { month: 'short', year: 'numeric' });
                travelPeriod = `${fmt(booking.offer.startDate)} - ${fmt(booking.offer.endDate)}`;
            }
        }

        // Il core create di Strapi v5 pubblicherebbe subito: si usa il Document
        // Service con status 'draft'.
        const review = await strapi.documents('api::review.review').create({
            data: {
                rating,
                content,
                authorName,
                travelPeriod,
                verified,
                user: user?.id ?? null,
                trip: trip.documentId,
            } as any,
            status: 'draft',
        });

        const sanitized = await this.sanitizeOutput(review, ctx);
        ctx.status = 201;
        return this.transformResponse(sanitized);
    },

    async myReviews(ctx) {
        const user = ctx.state.user;
        if (!user) {
            return ctx.unauthorized();
        }
        return { data: await listReviews({ user: { id: user.id } }) };
    },

    // Lista per la dashboard (solo admin): prima quelle da approvare.
    async moderation(ctx) {
        const reviews = await listReviews();
        reviews.sort((a, b) => Number(!!a.publishedAt) - Number(!!b.publishedAt));
        return {
            data: reviews,
            meta: { pending: reviews.filter((r) => !r.publishedAt).length },
        };
    },

    // Moderazione dalla dashboard: il content API v5 non espone publish/unpublish,
    // quindi li esponiamo come route custom riservate al ruolo admin.
    async publish(ctx) {
        return setPublished(ctx, true);
    },

    async unpublish(ctx) {
        return setPublished(ctx, false);
    }
}));


import { GoogleGenerativeAI } from "@google/generative-ai";
import { createHash } from "crypto";
import { prisma } from "@/lib/lambda-prisma";
import { redis } from "@/lib/lambda-redis";

const genAI = new GoogleGenerativeAI(
  process.env.GEMINI_API_KEY!
);

type RecommendationInput = {
  title: string;
  description: string;
  Released: string;
};

const stopWords = new Set([
  "best", "top", "movies", "movie",
  "films", "film", "show", "series"
]);

export const handler = async (event: any) => {
   try {
    const secret =
      event.headers?.["x-lambda-secret"] ||
      event.headers?.["X-Lambda-Secret"];

    if (
      !process.env.LAMBDA_SHARED_SECRET ||
      secret !== process.env.LAMBDA_SHARED_SECRET
    ) {
      return {
        statusCode: 401,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Unauthorized" }),
      };
    }
    
    // Read incoming request
    const { userId, preferences, seen = [] } =
      JSON.parse(event.body || "{}");

    if (!userId || !preferences) {
      return {
        statusCode: 400,
        body: JSON.stringify({
          error: "userId and preferences are required"
        })
      };
    }

    // Normalize preferences
    let query = preferences.toLowerCase();

    query = query
      .split(/\s+/)
      .filter((word: string) => !stopWords.has(word))
      .join(" ");

    const seenTitles = Array.isArray(seen)
      ? [...new Set(
          seen.filter(
            (title: unknown): title is string =>
              typeof title === "string"
          )
        )]
      : [];

    // Create Redis cache key
    const cacheInput = JSON.stringify({
      query,
      seen: seenTitles
    });

    const cacheHash = createHash("sha256")
      .update(cacheInput)
      .digest("hex")
      .slice(0, 20);

    const key = `movies:${userId}:${cacheHash}`;

    // Check Redis cache
    const cached = await redis.get(key);

    if (cached) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "cache",
          ...cached
        })
      };
    }

    // Fetch saved and liked movies from PostgreSQL
    const [savedMovies, likedMovies] = await Promise.all([
      prisma.savedMovie.findMany({
        where: { userId },
        select: { title: true }
      }),

      prisma.movieReaction.findMany({
        where: {
          userId,
          reaction: "like"
        },
        select: { title: true }
      })
    ]);

    const savedTitles = savedMovies.map(
      (entry) => entry.title
    );

    const likedTitles = likedMovies.map(
      (entry) => entry.title
    );

    // Generate recommendations with Gemini
    const prompt = `
You are a JSON generator.

Return ONLY valid JSON.
Do NOT use markdown or explain anything.

Return exactly this format:

{
  "movies": [
    {
      "title": "Movie name",
      "description": "Short description",
      "Released": "Released year"
    }
  ],
  "series": [
    {
      "title": "Series name",
      "description": "Short description",
      "Released": "Released year"
    }
  ]
}

Recommend exactly 4 movies and 4 series
for someone who likes: ${preferences}.

Exclude: ${
  [...savedTitles, ...likedTitles, ...seenTitles].join(", ")
}

Make sure BOTH arrays are filled.
`;

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash-lite"
    });

    const result = await model.generateContent(prompt);
    const response = await result.response;

    let text = await response.text();

    text = text
      .replace(/```json/g, "")
      .replace(/```/g, "")
      .trim();

    let parsed: {
      movies: RecommendationInput[];
      series: RecommendationInput[];
    };

    try {
      parsed = JSON.parse(text);
    } catch (error) {
      console.error("JSON parse error:", error);

      return {
        statusCode: 500,
        body: JSON.stringify({
          error: "Invalid AI response"
        })
      };
    }

    // Fetch movie posters and TMDB IDs
    const getMovieData = async (
      title: string,
      type: "movie" | "tv"
    ) => {
      try {
        const url =
          `https://api.themoviedb.org/3/search/${type}` +
          `?api_key=${process.env.TMDB_API_KEY}` +
          `&query=${encodeURIComponent(title)}`;

        const res = await fetch(url);
        const data = await res.json();

        if (data.results?.length > 0) {
          const movie = data.results[0];

          return {
            image: movie.poster_path
              ? `https://image.tmdb.org/t/p/w500${movie.poster_path}`
              : null,
            id: movie.id
          };
        }

        return { image: null, id: null };
      } catch (error) {
        console.error("TMDB error:", error);
        return { image: null, id: null };
      }
    };

    const [movies, series] = await Promise.all([
      Promise.all(
        parsed.movies.map(async (movie) => {
          const data = await getMovieData(
            movie.title,
            "movie"
          );

          return {
            ...movie,
            image: data.image,
            tmdbId: data.id
          };
        })
      ),

      Promise.all(
        parsed.series.map(async (show) => {
          const data = await getMovieData(
            show.title,
            "tv"
          );

          return {
            ...show,
            image: data.image,
            tmdbId: data.id
          };
        })
      )
    ]);

    const finalData = { movies, series };

    // Cache recommendations for 10 minutes
    await redis.set(key, finalData, { ex: 600 });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "recommend api",
        ...finalData
      })
    };

  } catch (error) {
    console.error("Lambda error:", error);

    return {
      statusCode: 500,
      body: JSON.stringify({
        error: "Something went wrong"
      })
    };
  }
};

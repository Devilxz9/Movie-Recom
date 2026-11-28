import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]/route";
export const POST = async (req: Request) => {
  try {
    // 1. Authenticate user using NextAuth
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return Response.json(
        { error: "Unauthorized" },
        { status: 401 }
      );
    }

    // 2. Read request from frontend
    const { preferences, seen = [] } = await req.json();

    if (!preferences) {
      return Response.json(
        { error: "Preferences are required" },
        { status: 400 }
      );
    }

    // 3. Send request to AWS Lambda through API Gateway
    const lambdaResponse = await fetch(
      process.env.LAMBDA_RECOMMENDATION_URL!,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-lambda-secret": process.env.LAMBDA_SHARED_SECRET!,
        },
        body: JSON.stringify({
          userId: session.user.id,
          preferences,
          seen,
        }),
        cache: "no-store",
      }
    );

    // 4. Receive Lambda response
    const data = await lambdaResponse.json();

    // 5. Return recommendations to frontend
    return Response.json(data, {
      status: lambdaResponse.status,
    });

  } catch (error) {
    console.error("Recommendation API error:", error);

    return Response.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
};
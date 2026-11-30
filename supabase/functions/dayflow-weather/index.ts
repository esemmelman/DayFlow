const cors = {
 "Access-Control-Allow-Origin": "*",
 "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
 "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(data: unknown, status = 200) {
 return Response.json(data, { status, headers: { ...cors, "Cache-Control": "no-store" } });
}

Deno.serve(async (request) => {
 if (request.method === "OPTIONS") return new Response(null, { headers: cors });
 if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);

 const authorization = request.headers.get("Authorization");
 if (!authorization?.startsWith("Bearer ")) return reply({ error: "Sign-in required" }, 401);
 const key = Deno.env.get("GOOGLE_WEATHER_API_KEY");
 const email = Deno.env.get("DAYFLOW_WEATHER_EMAIL")?.trim().toLowerCase();
 if (!key || !email) return reply({ error: "Google Weather is not configured" }, 503);

 const signal = AbortSignal.timeout(10000);
 try {
  const auth = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
   headers: { Authorization: authorization, apikey: Deno.env.get("SUPABASE_ANON_KEY")! },
   signal,
  });
  if (!auth.ok) return reply({ error: "Sign-in required" }, 401);
  const user = await auth.json();
  if (!user.email_confirmed_at || user.email?.toLowerCase() !== email) {
   return reply({ error: "Forecast access denied" }, 403);
  }

  const location = await request.json().catch(() => null);
  const { latitude, longitude } = location ?? {};
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
   return reply({ error: "Invalid location" }, 400);
  }

  const params = new URLSearchParams({
   "location.latitude": String(latitude),
   "location.longitude": String(longitude),
   hours: "168",
   pageSize: "24",
   unitsSystem: "IMPERIAL",
  });
  const hours = [];
  let timezone;
  for (let page = 0; page < 7; page++) {
   const response = await fetch("https://weather.googleapis.com/v1/forecast/hours:lookup?" + params, {
    headers: { "X-Goog-Api-Key": key },
    signal,
   });
   if (!response.ok) return reply({ error: "Google Weather request failed" }, 502);
   const data = await response.json();
   timezone = data.timeZone?.id ?? timezone;
   for (const hour of data.forecastHours ?? []) {
    const timestamp = Date.parse(hour.interval?.startTime) / 1000;
    if (!Number.isFinite(timestamp)) continue;
    const amount = hour.precipitation?.qpf;
    hours.push({
     timestamp,
     temperature: hour.temperature?.degrees,
     amount: amount?.unit === "MILLIMETERS" ? amount.quantity / 25.4 : amount?.quantity,
     chance: hour.precipitation?.probability?.percent,
    });
   }
   if (!data.nextPageToken || hours.length >= 168) break;
   params.set("pageToken", data.nextPageToken);
  }
  if (!timezone || !hours.length) return reply({ error: "Google Weather returned no forecast" }, 502);
  return reply({ timezone, hours: hours.slice(0, 168) });
 } catch {
  return reply({ error: "Forecast unavailable" }, 502);
 }
});

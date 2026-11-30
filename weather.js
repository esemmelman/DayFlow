(() => {
 const button = document.getElementById('weatherBtn');
 const dialog = document.getElementById('weatherDialog');
 const status = document.getElementById('weatherStatus');
 const hours = document.getElementById('weatherHours');
 const source = document.getElementById('weatherSource');
 let activeRequest;

 function renderForecast({ hours: forecastHours, timezone }, google = false) {
  const dayFormat = new Intl.DateTimeFormat(undefined, {
   timeZone: timezone, weekday: 'long', month: 'short', day: 'numeric'
  });
  const timeFormat = new Intl.DateTimeFormat(undefined, {
   timeZone: timezone, hour: 'numeric', minute: '2-digit'
  });
  const forecast = document.createDocumentFragment();
  let day, body;

  forecastHours.forEach(({ timestamp, temperature, amount, chance }) => {
   const date = new Date(timestamp * 1000);
   const label = dayFormat.format(date);
   if (label !== day) {
    day = label;
    const table = document.createElement('table');
    table.createCaption().textContent = label;
    const header = table.createTHead().insertRow();
    for (const title of ['Hour starting', 'Temp.', google ? 'Precip. amount' : 'Rainfall', 'Precip. chance']) {
     const cell = document.createElement('th');
     cell.scope = 'col';
     cell.textContent = title;
     header.append(cell);
    }
    body = table.createTBody();
    forecast.append(table);
   }

   const row = body.insertRow();
   const time = document.createElement('th');
   time.scope = 'row';
   time.textContent = timeFormat.format(date);
   row.append(time);

   row.insertCell().textContent = Number.isFinite(temperature) ? Math.round(temperature) + ' °F' : '—';
   row.insertCell().textContent = Number.isFinite(amount)
    ? (amount > 0 && amount < 0.001 ? '<0.001' : String(Number(amount.toFixed(3)))) + ' in' : '—';
   row.insertCell().textContent = Number.isFinite(chance) ? chance + '%' : '—';
  });

  if (!forecast.childElementCount) throw new Error('Empty forecast');
  hours.replaceChildren(forecast);
  source.hidden = false;
  source.textContent = google ? 'Google Maps · Source: Includes weather data from Google.' : 'Weather data by Open-Meteo';
  hours.hidden = false;
  hours.scrollTop = 0;
 }

 button.addEventListener('click', async () => {
  if (dialog.open) return;
  const request = new AbortController();
  activeRequest = request;
  hours.hidden = true;
  source.hidden = true;
  status.textContent = 'Getting your location…';
  dialog.showModal();

  let location;
  try {
   location = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 10000, maximumAge: 300000 });
   });
  } catch (error) {
   if (activeRequest === request && dialog.open) {
    status.textContent = error?.code === 1
     ? 'Allow location access in your browser, then reopen Wthr.'
     : 'Your location is unavailable. Reopen Wthr to try again.';
   }
   return;
  }

  if (activeRequest !== request || !dialog.open) return;
  status.textContent = 'Loading hourly forecast…';
  const latitude = Number(location.coords.latitude.toFixed(2));
  const longitude = Number(location.coords.longitude.toFixed(2));
  try {
   const { data: sessionData } = await supabaseClient?.auth.getSession() ?? {};
   if (activeRequest !== request || !dialog.open) return;
   if (sessionData?.session) {
    const { data, error } = await supabaseClient.functions.invoke('dayflow-weather', {
     body: { latitude, longitude },
     signal: request.signal
    });
    if (activeRequest !== request || !dialog.open) return;
    if (!error) {
     renderForecast(data, true);
     status.textContent = '';
     return;
    }
   }
  } catch {
   // Open-Meteo is available if the Google forecast cannot be loaded.
  }
  if (activeRequest !== request || !dialog.open) return;
  const params = new URLSearchParams({
   latitude: String(latitude),
   longitude: String(longitude),
   hourly: 'temperature_2m,rain,showers,precipitation_probability',
   forecast_hours: '169',
   timezone: 'auto',
   timeformat: 'unixtime',
   temperature_unit: 'fahrenheit',
   precipitation_unit: 'inch'
  });

  const timeout = setTimeout(() => request.abort(), 15000);
  try {
   const response = await fetch('https://api.open-meteo.com/v1/forecast?' + params, { signal: request.signal });
   if (!response.ok) throw new Error('Forecast request failed');
   const data = await response.json();
   if (activeRequest !== request || !dialog.open) return;
   const { hourly, timezone } = data;
   renderForecast({
    timezone,
    hours: hourly.time.slice(0, -1).map((timestamp, index) => {
     // Open-Meteo reports precipitation for the hour ending at each timestamp.
     const rain = hourly.rain[index + 1];
     const showers = hourly.showers[index + 1];
     return {
      timestamp,
      temperature: hourly.temperature_2m[index],
      amount: Number.isFinite(rain) && Number.isFinite(showers) ? rain + showers : null,
      chance: hourly.precipitation_probability[index + 1]
     };
    })
   });
   status.textContent = '';
  } catch {
   if (activeRequest === request && dialog.open) {
    status.textContent = 'The forecast is unavailable. Reopen Wthr to try again.';
   }
  } finally {
   clearTimeout(timeout);
  }
 });

 dialog.addEventListener('close', () => {
  if (!dialog.open) activeRequest?.abort();
 });
})();

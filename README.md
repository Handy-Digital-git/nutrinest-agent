# NutriNest Agent

This crawler pulls product data from OpenFoodFacts and inserts a narrowed set of records into the `foods` table.

## Current filters

The crawler now enforces all of the following before insert:

- Products must have both a name and a brand
- Only products tagged for the United Kingdom
- Only products whose brand matches the selected supermarket
- No duplicate barcodes in the same run
- No duplicate name and brand combinations in the same run
- No duplicate name and brand combinations already in the database
- No OpenFoodFacts image URLs are stored

## Run options

Environment variables:

- `SUPERMARKET`: supermarket brand to crawl. Defaults to `aldi`.
- `SINGLE_PAGE=1`: process exactly one page and exit.
- `PAGE=12`: page number used when `SINGLE_PAGE=1`.
- `CONTINUOUS=1`: keep cycling forever instead of exiting after one crawl pass.
- `CYCLE_DELAY_MS=3600000`: wait time between crawl cycles in continuous mode. Minimum is 60000.
- `DISABLE_PROGRESS=1`: ignore saved page progress for the run.
- `RESET_PROGRESS=1`: reset saved progress for the active filter set before starting.

Allowed `SUPERMARKET` values:

- `aldi`
- `asda`
- `co-op`
- `iceland`
- `lidl`
- `marks-and-spencer`
- `morrisons`
- `ocado`
- `sainsburys`
- `tesco`
- `waitrose`

## Examples

Run the default supermarket:

```sh
npm run dev
```

Run Tesco only:

```sh
SUPERMARKET=tesco npm run dev
```

Run a single page for Morrisons and ignore saved progress:

```sh
SUPERMARKET=morrisons SINGLE_PAGE=1 PAGE=3 DISABLE_PROGRESS=1 npm run dev
```

Run continuously with a 30 minute pause between crawl cycles:

```sh
SUPERMARKET=tesco CONTINUOUS=1 CYCLE_DELAY_MS=1800000 npm start
```

## Server Hosting

If you want this running on a server continuously, use a small VPS with PM2.

Recommended providers:

- Hetzner Cloud
- DigitalOcean
- Linode

Recommended server size:

- 1 vCPU
- 2 GB RAM
- Ubuntu 22.04 or 24.04

Basic setup:

```sh
sudo apt update && sudo apt install -y git curl
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2
git clone <your-repo-url>
cd nutrinest-agent
npm install
```

Create a `.env` file with at least:

```env
SUPABASE_URL=your_supabase_url
SUPABASE_SERVICE_KEY=your_service_role_key
SUPERMARKET=tesco
CONTINUOUS=1
CYCLE_DELAY_MS=1800000
```

Start it with PM2:

```sh
pm2 start ecosystem.config.cjs --env production
pm2 save
pm2 startup
```

Useful PM2 commands:

```sh
pm2 status
pm2 logs nutrinest-agent
pm2 restart nutrinest-agent
pm2 stop nutrinest-agent
```

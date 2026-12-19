# EpiWatch hosted hackathon demo

This Compose project runs the 36-district, seven-day synthetic replay on a Linux x86-64 server behind Caddy HTTPS. Express uses a dedicated MongoDB Atlas replica set database, and the internal FastAPI service loads the team's frozen models. Use fictional data and share demo account credentials privately.

## 1. Get the replay kit before provisioning a server

On the team machine containing the full processed simulation and both trained models, run this from the epiwatch checkout using its Python environment:

~~~powershell
python -m pipelines.generation.export_week ..\EpiWatch-week
~~~

The result contains data/ and ml/artifacts/. A clone alone does not supply these. Use the team's trusted copy. Pulse and Horizon load serialized Python models. This deployment targets the AMD64 Linux wheels for the replay versions in requirements-replay.txt. Allow the kit and a Python 3.14 test run to determine model compatibility.

## 2. Create the server and database

Use an Ubuntu 24.04 x86-64 VPS with a public IPv4 address. Start with 4 vCPU, 8 GB RAM and 40 GB disk as a staging estimate. Enable SSH key access. Allow SSH from your IP and allow public TCP ports 80 and 443. Create a DNS A record for your domain pointing to the VPS. Add AAAA only if the server also accepts IPv6 connections.

In Atlas create a replica set cluster with sufficient storage, a dedicated database user with readWrite on epiwatch_demo and an IP access list entry for the server's egress IP. Copy the driver's mongodb+srv connection string. Put /epiwatch_demo before the query string. URL-encode special characters in the username and password. A fresh, dedicated database is required for the first deployment.

## 3. Install Docker and copy the kit

Connect from PowerShell with ssh using the username and IP supplied by your provider. Install Docker Engine and the Compose plugin with the [official Ubuntu instructions](https://docs.docker.com/engine/install/ubuntu/), then run:

~~~bash
sudo docker run --rm hello-world
sudo docker compose version
sudo apt-get update
sudo apt-get install -y git git-lfs openssl
git lfs install
GIT_LFS_SKIP_SMUDGE=1 git clone --branch epiwatch --single-branch https://github.com/rihanpathan-6509/PICT_hackathon.git
cd PICT_hackathon
~~~

From Windows, scp the EpiWatch-week directory to your SSH user's home. On the server, move it to /opt/epiwatch-kit. The expected layout is /opt/epiwatch-kit/data and /opt/epiwatch-kit/ml/artifacts. Grant read and directory traversal to container UID 65534 within this dedicated kit. If using Ubuntu with ACLs:

~~~bash
sudo apt-get install -y acl
sudo setfacl -R -m u:65534:rX /opt/epiwatch-kit
~~~

## 4. Configure and start

From the repo root:

~~~bash
cd deployment/staging
bash configure.sh
sudo docker compose config --quiet
sudo docker compose up -d --build
sudo docker compose ps -a
~~~

Enter the DNS hostname and Atlas URI at the prompts. The script creates private secrets once. Keep .env private and back it up securely. The prepare job should show Exited (0), ml and backend should become healthy, and web should be running. The first start builds images and initializes the demo database. If startup stops, run:

~~~bash
sudo docker compose logs --tail=60 prepare ml backend web
~~~

## 5. Sign in and test

Open your HTTPS domain. Check /health for db and ml_service both ok. Obtain the initial password for a demo account in your own server terminal:

~~~bash
sudo docker compose exec -T backend node --input-type=module -e "import {accountPassword} from './app/services/hostedPassword.js'; console.log(accountPassword(process.env.DEMO_PASSWORD, process.argv[1]))" state_admin@demo.invalid
~~~

Repeat with hospital_reporter@demo.invalid, laboratory_reporter@demo.invalid, district_officer@demo.invalid or analyst@demo.invalid as needed. Keep the generated master secret fixed for the lifetime of the seeded database. Changing it does not rotate existing accounts.

Sign in to the reporting roles, select Solapur and submit the two reports for 22 October 2024. As state admin, advance one day from 21 October, then inspect the accepted reports, Horizon and Shield. Reload, then sign in as a district officer to check role scope. A replay advance consumes one of the seven days in that database. For an independent judges' run, begin with a fresh dedicated Atlas database.

## 6. Subsequent deployments

Back up Atlas and the private staging settings. From this directory run git pull --ff-only and sudo docker compose up -d --build. Data stays in Atlas. The named Caddy volume holds TLS state. Keep the same replay kit for the existing run and use a new database for a different kit.

Run only one backend worker and one ML replica for this staging configuration. A successful Compose config check validates configuration only. Confirm the public URL and an actual replay day on your server.

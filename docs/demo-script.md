# CloudWise demo video script (about 2 minutes 30 seconds)

Record the project in your own voice and show the running app. Keep personal roll-number details off screen if you do not need them in the recording. Replace the local URL with the deployed one after you configure Supabase and a free host.

## 0:00–0:20 · Introduce the problem

“This is CloudWise, my Problem 2 cloud service-model and cost advisor. I enter a workload, compare IaaS, PaaS, SaaS, reserved capacity, and on-premise costs using the fictional ABES Cloud rate card, and see how elastic scaling behaves over a day. Nothing here creates a real cloud resource or charge.”

## 0:20–0:50 · Enter workload details

Show the College ERP template, 800 monthly users, storage and data-transfer values. Point out that the template is a 24-hour requests-per-second curve. Mention the custom option accepts exactly 24 values. Toggle OS-level control and data-on-campus once, then run the estimate so the recommendation changes. Explain the selected service model and deployment model in your own words.

## 0:50–1:20 · Explain the cost comparison

Scroll to the five-model cost table. Point to compute, storage, and transfer as separate components. Explain that on-demand IaaS chooses the cheapest modeled VM tier, reserved IaaS receives the stated 40% discount but is charged for all 720 hours, and the 24-hour load repeats for the 30-day elastic compute total. Point out that SaaS is priced per user and on-premise uses the stated 36-month amortization.

## 1:20–1:50 · Show elasticity and the delay

Show the traffic and provisioned-instance chart and open the hourly table. Explain the rule: `ceil(requests per second / (instance capacity × 70%))`, with at least one instance. When demand requires a scale-up, the added instance serves from the following hour. Point to the red breach markers and the over-provisioning estimate.

## 1:50–2:15 · Save and compare scenarios

Name and save the current scenario. Open its share link, then save a second workload and compare both. For the recorded production demo, confirm the scenario is persisted in Supabase; the local preview uses temporary memory and clears on restart.

## 2:15–2:30 · Architecture and close

Show the architecture diagram. Explain that the Node app serves the frontend and REST API, Supabase stores scenarios, and no object storage is needed. End by showing `/health` returning JSON. Do not claim that the app is deployed or database-backed until you have configured and checked those services yourself.

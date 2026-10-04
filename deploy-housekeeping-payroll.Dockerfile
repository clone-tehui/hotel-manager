FROM hotel-manager-api:20261004-housekeeping
WORKDIR /app
COPY apps/api/src/housekeeping-sync/housekeeping-details.controller.ts src/housekeeping-sync/housekeeping-details.controller.ts
RUN ./node_modules/.bin/nest build

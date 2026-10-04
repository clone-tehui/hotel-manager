import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsArray, IsIn, IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { ApiKeyGuard } from '../api-keys/api-key.guard';
import { ApiKeyScope } from '../api-keys/api-key-scope.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

class CleaningReportDto {
  @IsString() @MaxLength(100) taskId!: string;
  @IsIn(['IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'REWORK_REQUIRED']) phase!: string;
  @IsISO8601() occurredAt!: string;
  @IsOptional() @IsISO8601() startedAt?: string;
  @IsOptional() @IsISO8601() submittedAt?: string;
  @IsOptional() @IsString() reservationId?: string;
  @IsArray() participants!: unknown[];
  @IsArray() photos!: unknown[];
}

@Controller('housekeeping-details')
export class HousekeepingDetailsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('rooms/:id/bedrooms')
  @UseGuards(ApiKeyGuard)
  @ApiKeyScope('housekeeping:rooms:read')
  async bedrooms(@Param('id') id: string) {
    const room = await this.prisma.room.findFirst({ where: { id, deletedAt: null, isActive: true }, select: { id: true, roomType: { select: { name: true } } } });
    if (!room) throw new NotFoundException('ROOM_NOT_FOUND');
    const match = room.roomType?.name.trim().match(/(?:^|\s)([1-5])\s*(?:PN|phòng\s*ngủ|bedrooms?)(?=$|\s|[(),;/-])/i);
    return { ok: true, data: { roomId: room.id, bedroomCount: match ? Number(match[1]) : null } };
  }

  @Get('stays/:id/lost-found-context')
  @UseGuards(ApiKeyGuard)
  @ApiKeyScope('housekeeping:reservations:read')
  async guestContext(@Param('id') id: string) {
    const stay = await this.prisma.reservation.findFirst({ where: { id, deletedAt: null, status: 'CHECKED_OUT' }, select: { id: true, roomId: true, reservationCode: true, status: true, checkInDate: true, checkOutDate: true, actualCheckIn: true, actualCheckOut: true, guests: { select: { isPrimary: true, guest: { select: { fullName: true, phone: true } } } } } });
    if (!stay) throw new NotFoundException('CHECKED_OUT_STAY_NOT_FOUND');
    return { ok: true, data: { reservationId: stay.id, roomId: stay.roomId, reservationCode: stay.reservationCode, status: stay.status, checkInAt: stay.actualCheckIn || stay.checkInDate, checkOutAt: stay.actualCheckOut || stay.checkOutDate, guests: stay.guests.map(guest => ({ ...guest.guest, isPrimary: guest.isPrimary })) } };
  }

  @Post('rooms/:roomId/reports')
  @UseGuards(ApiKeyGuard)
  @ApiKeyScope('housekeeping:rooms:write')
  async report(@Param('roomId') roomId: string, @Body() input: CleaningReportDto) {
    const room = await this.prisma.room.findFirst({ where: { id: roomId, deletedAt: null, isActive: true }, select: { id: true } });
    if (!room) throw new NotFoundException('ROOM_NOT_FOUND');
    const occurredAt = new Date(input.occurredAt);
    if (occurredAt.getTime() > Date.now() + 300000 || input.participants.length > 30 || input.photos.length > 200) throw new BadRequestException('INVALID_REPORT');
    if (input.reservationId) {
      const stay = await this.prisma.reservation.findFirst({ where: { id: input.reservationId, roomId }, select: { id: true } });
      if (!stay) throw new ConflictException('REPORT_STAY_ROOM_MISMATCH');
    }
    return this.prisma.$transaction(async transaction => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${roomId}))`;
      const existing = await transaction.housekeepingReport.findUnique({ where: { taskId: input.taskId } });
      if (existing && existing.roomId !== roomId) throw new ConflictException('REPORT_ROOM_MISMATCH');
      if (existing && existing.occurredAt >= occurredAt) return { ok: true, data: { duplicateOrOlder: true } };
      const report = JSON.parse(JSON.stringify(input));
      await transaction.housekeepingReport.upsert({ where: { taskId: input.taskId }, create: { taskId: input.taskId, roomId, phase: input.phase, occurredAt, report }, update: { phase: input.phase, occurredAt, report } });
      return { ok: true, data: { taskId: input.taskId, phase: input.phase } };
    });
  }

  @Get('operations')
  @UseGuards(JwtAuthGuard)
  @ApiKeyScope('housekeeping:rooms:read')
  async operations() {
    const rooms = await this.prisma.room.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true } });
    const reports = await this.prisma.housekeepingReport.findMany({ where: { roomId: { in: rooms.map(room => room.id) } }, distinct: ['roomId'], orderBy: { occurredAt: 'desc' }, select: { roomId: true, phase: true, occurredAt: true, report: true } });
    const start = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }) + 'T00:00:00+07:00');
    const occupied = await this.prisma.reservation.findMany({ where: { status: 'IN_HOUSE', deletedAt: null }, select: { roomId: true } });
    return { ok: true, data: rooms.map(room => {
      const latest = reports.find(report => report.roomId === room.id);
      return { roomId: room.id, guestInHouse: occupied.some(stay => stay.roomId === room.id), phase: latest?.phase || null, cleanedToday: !!latest && ['SUBMITTED', 'APPROVED'].includes(latest.phase) && latest.occurredAt >= start, occurredAt: latest?.occurredAt || null };
    }), serverTime: new Date().toISOString() };
  }

}

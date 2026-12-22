import { Prisma } from '@prisma/client';
import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateGuestDto } from './dto/create-guest.dto';
import { UpdateGuestDto } from './dto/update-guest.dto';
import { QueryGuestDto } from './dto/query-guest.dto';
import { paginate, paginatedResponse } from '../common/dto/pagination.dto';

@Injectable()
export class GuestsService {
  constructor(private prisma: PrismaService) {}

  async findAll(query: QueryGuestDto) {
    const { page = 1, limit = 20, q, isVip } = query;
    const where: any = {};

    if (q) {
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { email:    { contains: q, mode: 'insensitive' } },
        { phone:    { contains: q, mode: 'insensitive' } },
        { idNumber: { contains: q, mode: 'insensitive' } },
        { company:  { contains: q, mode: 'insensitive' } },
      ];
    }
    if (isVip !== undefined) where.isVip = isVip;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.guest.findMany({
        where,
        orderBy: { fullName: 'asc' },
        ...paginate(page, limit),
        include: { _count: { select: { reservationGuests: true } } },
      }),
      this.prisma.guest.count({ where }),
    ]);
    return paginatedResponse(items, total, page, limit);
  }

  async findOne(id: string) {
    const guest = await this.prisma.guest.findUnique({
      where: { id },
      include: {
        reservationGuests: {
          include: {
            reservation: {
              select: {
                id: true, reservationCode: true, checkInDate: true,
                checkOutDate: true, status: true, totalAmount: true,
                room: { select: { number: true } },
              },
            },
          },
          orderBy: { reservation: { checkInDate: 'desc' } },
          take: 10,
        },
      },
    });
    if (!guest) throw new NotFoundException(`Khách hàng #${id} không tồn tại`);
    return guest;
  }

  async create(dto: CreateGuestDto) {
    return this.prisma.$transaction(async (tx) => {
      const retry = await this.findUnusedRetry(tx, dto);
      if (dto.idNumber) {
        const exists = await tx.guest.findUnique({ where: { idNumber: dto.idNumber } });
        if (exists && exists.id !== retry?.id)
          throw new ConflictException(`CMND/Hộ chiếu "${dto.idNumber}" đã được đăng ký`);
      }
      return retry ? tx.guest.update({ where: { id: retry.id }, data: dto }) : tx.guest.create({ data: dto });
    });
  }
  // The booking form creates the guest before the booking. When the booking fails and staff save
  // again, reuse the profile made moments ago that no booking uses. Placeholder phones are skipped.
  private async findUnusedRetry(tx: Prisma.TransactionClient, dto: CreateGuestDto) {
    const fullName = String(dto.fullName ?? '').trim();
    const phone = String(dto.phone ?? '').trim();
    if (!fullName || phone.replace(/\D/g, '').length < 9)
      return null;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'guest-create:' + phone + ':' + fullName.toLowerCase()}, 0))`;
    const found = await tx.guest.findFirst({
      where: { phone: dto.phone, fullName: dto.fullName, createdAt: { gte: new Date(Date.now() - 120000) }, reservationGuests: { none: {} } },
      orderBy: { createdAt: 'desc' },
    });
    return found && (!found.idNumber || !dto.idNumber || found.idNumber === dto.idNumber) ? found : null;
  }

  async update(id: string, dto: UpdateGuestDto) {
    await this.findOne(id);

    if (dto.idNumber) {
      const dup = await this.prisma.guest.findFirst({
        where: { idNumber: dto.idNumber, id: { not: id } },
      });
      if (dup) throw new ConflictException(`CMND/Hộ chiếu "${dto.idNumber}" đã được đăng ký cho khách khác`);
    }
    return this.prisma.guest.update({ where: { id }, data: dto });
  }

  async remove(id: string) {
    await this.findOne(id);

    const links = await this.prisma.reservationGuest.count({ where: { guestId: id } });
    if (links > 0) {
      throw new BadRequestException('Không thể xoá khách đã có lịch sử booking. Hãy giữ hồ sơ để bảo toàn dữ liệu vận hành.');
    }

    return this.prisma.guest.delete({ where: { id } });
  }
}

import type { GreetResponse, NewcomersResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from '../../api';
import { newcomersKey } from '../../components/Rituals';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Avatar, Button, EmptyState, ErrorText, ListSkeleton } from '../../components/ui';
import { formatDateTime } from '../../format';
import { openLocation } from '../../navigation';
import { displayName, useMembers, useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

export default function Newcomers() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  const [sentTo, setSentTo] = useState<string[]>([]);
  const newcomers = useQuery({
    queryKey: newcomersKey(serverId),
    queryFn: () => api<NewcomersResponse>(`/api/servers/${serverId}/newcomers`),
  });
  const greet = useMutation({
    mutationFn: (userId: string) => api<GreetResponse>(`/api/servers/${serverId}/newcomers/${userId}/greet`, { method: 'POST' }),
    onSuccess: (result) => {
      queryClient.setQueryData<NewcomersResponse>(newcomersKey(serverId), (current) =>
        current && { ...current, newcomers: current.newcomers.map((n) => (n.user.id === result.newcomer.user.id ? result.newcomer : n)) },
      );
      if (result.dmChannelId) {
        router.back();
        openLocation({ serverId: null, channelId: result.dmChannelId });
      } else {
        setSentTo((ids) => [...ids, result.newcomer.user.id]);
      }
    },
  });
  const data = newcomers.data;
  return (
    <View style={{ flex: 1, backgroundColor: colors.base, paddingTop: insets.top }}>
      <ScreenHeader title={t('rituals.newcomers.title')} subtitle={server?.name} />
      {newcomers.isPending ? (
        <ListSkeleton avatar rows={5} />
      ) : newcomers.isError ? (
        <View style={{ padding: space.lg }}>
          <ErrorText>{errorText(newcomers.error)}</ErrorText>
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={data?.newcomers ?? []}
          keyExtractor={(n) => n.user.id}
          contentContainerStyle={{ padding: space.md, gap: space.xs, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          ListHeaderComponent={
            <View style={styles.header}>
              <Text style={styles.hint}>{t('rituals.newcomers.hint')}</Text>
              {data && !data.greetChannelId && data.newcomers.some((n) => !n.friend) && <Text style={styles.hint}>{t('rituals.newcomers.noChannel')}</Text>}
              {greet.error && <ErrorText>{errorText(greet.error)}</ErrorText>}
            </View>
          }
          ListEmptyComponent={<EmptyState title={t('rituals.newcomers.empty')} />}
          renderItem={({ item }) => {
            const member = members?.find((m) => m.user.id === item.user.id);
            const name = member ? displayName(member) : (item.user.displayName ?? item.user.username);
            const canGreet = item.friend || !!data?.greetChannelId;
            return (
              <View style={styles.row}>
                <Avatar user={item.user} size={40} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={styles.name}>{name}</Text>
                  <Text numberOfLines={1} style={styles.sub}>
                    {sentTo.includes(item.user.id)
                      ? t('rituals.newcomers.sent')
                      : item.greetedBy
                        ? t('rituals.newcomers.greeted', { name: item.greetedBy.displayName ?? item.greetedBy.username })
                        : t('rituals.newcomers.joined', { time: formatDateTime(item.joinedAt) })}
                  </Text>
                </View>
                {canGreet && (
                  <Button
                    title={item.friend ? t('rituals.newcomers.greetFriend') : t('rituals.newcomers.greet')}
                    variant={item.greetedBy ? 'secondary' : 'primary'}
                    busy={greet.isPending && greet.variables === item.user.id}
                    disabled={greet.isPending}
                    onPress={() => greet.mutate(item.user.id)}
                  />
                )}
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    header: { gap: space.sm, paddingHorizontal: space.sm, paddingBottom: space.md },
    hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
    row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.sm, borderRadius: radius.xl, backgroundColor: colors.surface },
    name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
    sub: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular },
  }),
);

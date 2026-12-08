import { Permission } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { FlatList, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../api';
import { setPinned, usePins } from '../../community';
import { MessageCard } from '../../components/MessageCard';
import { ScreenHeader } from '../../components/ScreenHeader';
import { EmptyState, ErrorText, ListSkeleton, SheetItem } from '../../components/ui';
import { openLocation, type Location } from '../../navigation';
import { canAny, useServer } from '../../servers';
import { space, useColors } from '../../theme';

export default function Pins() {
  const colors = useColors();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { channelId, serverId } = useLocalSearchParams<{ channelId: string; serverId: string }>();
  const pins = usePins(channelId);
  const channel = useServer(serverId || null).data?.channels.find((c) => c.id === channelId);
  // DMs let either side pin; server channels need MANAGE_MESSAGES.
  const canPin = !serverId || (!!channel && !channel.archived && canAny(channel.permissions, Permission.MANAGE_MESSAGES | Permission.ADMINISTRATOR));
  const location: Location = { serverId: serverId || null, channelId };
  return (
    <View style={{ flex: 1, backgroundColor: colors.base, paddingTop: insets.top }}>
      <ScreenHeader title={t('pins.title')} />
      {pins.isPending ? (
        <ListSkeleton avatar rows={5} />
      ) : pins.isError ? (
        <View style={{ padding: space.lg }}>
          <ErrorText>{errorText(pins.error)}</ErrorText>
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={pins.data}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: space.md, gap: space.sm, paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          ListEmptyComponent={<EmptyState title={t('pins.emptyTitle')} text={t('pins.empty')} />}
          renderItem={({ item }) => (
            <MessageCard
              message={item}
              location={location}
              onPress={() => {
                openLocation(location);
                router.back();
              }}
              menu={(close) =>
                canPin && (
                  <SheetItem
                    icon="pin"
                    label={t('chat.unpin')}
                    onPress={() => {
                      close();
                      setPinned(channelId, item.id, false).catch((err: unknown) => Alert.alert(t('chat.unpin'), errorText(err)));
                    }}
                  />
                )
              }
            />
          )}
        />
      )}
    </View>
  );
}
